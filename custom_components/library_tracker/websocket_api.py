"""WebSocket API for HA Library Tracker."""

from __future__ import annotations

import asyncio
import base64
from functools import partial
import logging
from pathlib import Path
import time
from typing import Any
import uuid

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
import homeassistant.helpers.config_validation as cv
from homeassistant.loader import async_get_integration

from .api import (
    async_ai_lookup_series,
    async_find_cover_url,
    async_lookup_isbn,
    async_search_books_by_text,
)
from .const import CONF_GOOGLE_BOOKS_API_KEY, COVERS_DIR_NAME, COVERS_URL_BASE, DOMAIN
from .db import LibraryTrackerDatabase

_LOGGER = logging.getLogger(__name__)


def _get_db(hass: HomeAssistant) -> LibraryTrackerDatabase:
    """Get database instance from hass.data."""
    if DOMAIN not in hass.data or "db" not in hass.data[DOMAIN]:
        raise RuntimeError("Library Tracker database is not initialized.")
    return hass.data[DOMAIN]["db"]  # type: ignore[no-any-return]


def _save_cover_file(covers_dir_path: str, book_id: int, image_bytes: bytes) -> str:
    """Save image bytes to covers directory with a unique filename."""
    dir_path = Path(covers_dir_path)
    dir_path.mkdir(parents=True, exist_ok=True)
    filename = f"{book_id}_{int(time.time())}_{uuid.uuid4().hex[:8]}.jpg"
    target_path = dir_path / filename
    target_path.write_bytes(image_bytes)
    return filename


def _delete_cover_file_if_local(covers_dir_path: str, cover_url: str | None) -> None:
    """Remove a previously uploaded cover file from disk, if any.

    Every upload gets a unique filename (for cache-busting - see
    _save_cover_file), so replacing a cover or deleting its book would
    otherwise leave the old file behind forever. Only touches files under
    COVERS_URL_BASE (our own uploads) - a cover_url from Google Books/Open
    Library is a remote URL and is left alone. Best-effort: a missing or
    unremovable file isn't fatal to the surrounding operation.
    """
    if not cover_url or not cover_url.startswith(f"{COVERS_URL_BASE}/"):
        return
    filename = cover_url[len(f"{COVERS_URL_BASE}/") :]
    # Reject any path traversal/separators - filenames we generate never
    # contain them, so anything else here is not one of ours to delete.
    if not filename or "/" in filename or "\\" in filename:
        return
    file_path = Path(covers_dir_path) / filename
    try:
        file_path.unlink(missing_ok=True)
    except OSError:
        _LOGGER.debug("Could not remove old cover file %s", file_path, exc_info=True)


def _get_google_api_key(hass: HomeAssistant) -> str | None:
    """Extract Google Books API key from config entries if available."""
    entries = hass.config_entries.async_entries(DOMAIN)
    if not entries:
        return None
    entry = entries[0]
    key = entry.options.get(CONF_GOOGLE_BOOKS_API_KEY) or entry.data.get(
        CONF_GOOGLE_BOOKS_API_KEY
    )
    return str(key) if key else None


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/list",
        vol.Optional("status"): vol.In(["gelesen", "ungelesen", "wunschliste"]),
    }
)
@websocket_api.async_response
async def ws_books_list(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """List all books, optionally filtered by status."""
    try:
        db = _get_db(hass)
        status = msg.get("status")
        books = await hass.async_add_executor_job(db.get_books, status)
        connection.send_result(msg["id"], books)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/list: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/check_duplicates",
        vol.Optional("isbn", default=""): cv.string,
        vol.Required("title"): vol.All(cv.string, vol.Strip),
        vol.Required("author"): vol.All(cv.string, vol.Strip),
    }
)
@websocket_api.async_response
async def ws_books_check_duplicates(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Check for duplicate books matching ISBN or Title+Author."""
    try:
        db = _get_db(hass)
        isbn = msg.get("isbn", "")
        title = msg["title"]
        author = msg["author"]
        duplicates = await hass.async_add_executor_job(
            db.find_duplicate_books, isbn, title, author
        )
        connection.send_result(msg["id"], duplicates)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/check_duplicates: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/list_duplicates",
    }
)
@websocket_api.async_response
async def ws_books_list_duplicates(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """List all duplicate books in the library."""
    try:
        db = _get_db(hass)
        duplicates = await hass.async_add_executor_job(db.get_duplicate_books)
        connection.send_result(msg["id"], duplicates)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/list_duplicates: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/add",
        vol.Required("isbn"): vol.All(cv.string, vol.Strip),
        vol.Required("title"): vol.All(cv.string, vol.Strip),
        vol.Required("author"): vol.All(cv.string, vol.Strip),
        vol.Optional("published_date", default=""): cv.string,
        vol.Optional("cover_url", default=""): cv.string,
        vol.Required("status"): vol.In(["gelesen", "ungelesen", "wunschliste"]),
        vol.Optional("rating"): vol.Maybe(
            vol.All(vol.Coerce(int), vol.Range(min=1, max=5))
        ),
        vol.Optional("series_id"): vol.Maybe(vol.All(cv.string, vol.Strip)),
        vol.Optional("series_order"): vol.Maybe(vol.Coerce(int)),
    }
)
@websocket_api.async_response
async def ws_books_add(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Add a new book."""
    try:
        db = _get_db(hass)
        book = await hass.async_add_executor_job(
            db.add_book,
            msg["isbn"],
            msg["title"],
            msg["author"],
            msg["status"],
            msg.get("published_date"),
            msg.get("cover_url"),
            msg.get("rating"),
            msg.get("series_id"),
            msg.get("series_order"),
        )
        connection.send_result(msg["id"], book)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/add: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/list_by_series",
        vol.Required("series_id"): vol.All(cv.string, vol.Strip),
        vol.Optional("exclude_book_id"): vol.Maybe(vol.Coerce(int)),
    }
)
@websocket_api.async_response
async def ws_books_list_by_series(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """List all books in a series, optionally excluding a specific book."""
    try:
        db = _get_db(hass)
        series_id = msg["series_id"]
        exclude_book_id = msg.get("exclude_book_id")
        books = await hass.async_add_executor_job(
            db.get_books_by_series, series_id, exclude_book_id
        )
        connection.send_result(msg["id"], books)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/list_by_series: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/update",
        vol.Optional("book_id"): vol.Coerce(int),
        vol.Optional("status"): vol.In(["gelesen", "ungelesen", "wunschliste"]),
        vol.Optional("rating"): vol.Maybe(
            vol.All(vol.Coerce(int), vol.Range(min=1, max=5))
        ),
        vol.Optional("title"): vol.All(cv.string, vol.Strip),
        vol.Optional("author"): vol.All(cv.string, vol.Strip),
        vol.Optional("published_date"): cv.string,
        vol.Optional("cover_url"): cv.string,
    }
)
@websocket_api.async_response
async def ws_books_update(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Update an existing book."""
    try:
        db = _get_db(hass)
        book_id = msg.get("book_id")
        if book_id is None:
            connection.send_error(
                msg["id"], "invalid_format", "book_id is required"
            )
            return

        clear_rating = "rating" in msg and msg["rating"] is None
        rating = msg.get("rating") if not clear_rating else None

        # Remember the previous cover URL so a locally uploaded cover file
        # can be cleaned up after a successful change/clear (see
        # _delete_cover_file_if_local). Only relevant when the caller
        # actually passes cover_url - an update without it must never
        # delete anything.
        old_cover_url: str | None = None
        cover_url_changed = False
        if "cover_url" in msg:
            existing = await hass.async_add_executor_job(db.get_book, book_id)
            old_cover_url = existing["cover_url"] if existing else None
            cover_url_changed = msg["cover_url"] != old_cover_url

        updated = await hass.async_add_executor_job(
            db.update_book,
            book_id,
            msg.get("status"),
            rating,
            msg.get("title"),
            msg.get("author"),
            msg.get("published_date"),
            msg.get("cover_url"),
            clear_rating,
        )
        if updated is None:
            connection.send_error(
                msg["id"], "not_found", f"Book with id {book_id} not found"
            )
            return

        # Only delete the old file once the update succeeded - if it
        # failed, the old cover_url is still the one in use.
        if cover_url_changed and old_cover_url:
            covers_dir = hass.config.path(COVERS_DIR_NAME)
            await hass.async_add_executor_job(
                _delete_cover_file_if_local, covers_dir, old_cover_url
            )

        connection.send_result(msg["id"], updated)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/update: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/delete",
        vol.Optional("book_id"): vol.Coerce(int),
    }
)
@websocket_api.async_response
async def ws_books_delete(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Delete a book by id."""
    try:
        db = _get_db(hass)
        book_id = msg.get("book_id")
        if book_id is None:
            connection.send_error(
                msg["id"], "invalid_format", "book_id is required"
            )
            return

        # Fetch before deleting so a locally uploaded cover file (see
        # ws_books_upload_cover) doesn't become an orphan on disk once
        # the book row referencing it is gone.
        book = await hass.async_add_executor_job(db.get_book, book_id)

        deleted = await hass.async_add_executor_job(db.delete_book, book_id)
        if not deleted:
            connection.send_error(
                msg["id"], "not_found", f"Book with id {book_id} not found"
            )
            return

        if book is not None:
            covers_dir = hass.config.path(COVERS_DIR_NAME)
            await hass.async_add_executor_job(
                _delete_cover_file_if_local, covers_dir, book["cover_url"]
            )

        connection.send_result(msg["id"], {"success": True, "id": book_id})
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/delete: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/authors/list",
    }
)
@websocket_api.async_response
async def ws_authors_list(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """List all authors."""
    try:
        db = _get_db(hass)
        authors = await hass.async_add_executor_job(db.get_authors)
        connection.send_result(msg["id"], authors)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/authors/list: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/authors/set_favorite",
        vol.Optional("author_id"): vol.Coerce(int),
        vol.Required("is_favorite"): cv.boolean,
    }
)
@websocket_api.async_response
async def ws_authors_set_favorite(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Set favorite status of an author."""
    try:
        db = _get_db(hass)
        author_id = msg.get("author_id")
        if author_id is None:
            connection.send_error(
                msg["id"], "invalid_format", "author_id is required"
            )
            return

        updated = await hass.async_add_executor_job(
            db.set_author_favorite, author_id, msg["is_favorite"]
        )
        if updated is None:
            connection.send_error(
                msg["id"], "not_found", f"Author with id {author_id} not found"
            )
            return

        connection.send_result(msg["id"], updated)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/authors/set_favorite: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/authors/set_rating",
        vol.Optional("author_id"): vol.Coerce(int),
        vol.Required("rating"): vol.Maybe(
            vol.All(vol.Coerce(int), vol.Range(min=1, max=5))
        ),
    }
)
@websocket_api.async_response
async def ws_authors_set_rating(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Set or clear rating of an author."""
    try:
        db = _get_db(hass)
        author_id = msg.get("author_id")
        if author_id is None:
            connection.send_error(
                msg["id"], "invalid_format", "author_id is required"
            )
            return

        updated = await hass.async_add_executor_job(
            db.set_author_rating, author_id, msg["rating"]
        )
        if updated is None:
            connection.send_error(
                msg["id"], "not_found", f"Author with id {author_id} not found"
            )
            return

        connection.send_result(msg["id"], updated)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/authors/set_rating: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/author_releases/list",
    }
)
@websocket_api.async_response
async def ws_author_releases_list(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """List not-yet-ignored author release recommendations."""
    try:
        db = _get_db(hass)
        recommendations = await hass.async_add_executor_job(
            db.get_author_release_recommendations
        )
        connection.send_result(msg["id"], recommendations)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/author_releases/list: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/author_releases/ignore",
        vol.Required("notification_id"): vol.Coerce(int),
    }
)
@websocket_api.async_response
async def ws_author_releases_ignore(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Mark an author release recommendation as ignored."""
    try:
        db = _get_db(hass)
        found = await hass.async_add_executor_job(
            db.set_author_release_notification_ignored, msg["notification_id"]
        )
        if not found:
            connection.send_error(
                msg["id"],
                "not_found",
                f"Recommendation with id {msg['notification_id']} not found",
            )
            return
        connection.send_result(msg["id"], {"success": True})
    except Exception as err:
        _LOGGER.error("Error in library_tracker/author_releases/ignore: %s", err)
        connection.send_error(msg["id"], "db_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/lookup_isbn",
        vol.Required("isbn"): vol.All(cv.string, vol.Strip),
    }
)
@websocket_api.async_response
async def ws_lookup_isbn(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Look up book metadata by ISBN."""
    try:
        api_key = _get_google_api_key(hass)
        metadata = await async_lookup_isbn(hass, msg["isbn"], google_api_key=api_key)
        if metadata is None:
            connection.send_error(
                msg["id"], "not_found", f"No metadata found for ISBN: {msg['isbn']}"
            )
            return

        connection.send_result(msg["id"], metadata)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/lookup_isbn: %s", err)
        connection.send_error(msg["id"], "api_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/search_text",
        vol.Required("query"): vol.All(cv.string, vol.Strip, vol.Length(min=1)),
    }
)
@websocket_api.async_response
async def ws_books_search_text(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Search books by free text query."""
    try:
        api_key = _get_google_api_key(hass)
        session = async_get_clientsession(hass)
        results = await async_search_books_by_text(
            session, msg["query"], api_key=api_key
        )
        connection.send_result(msg["id"], results)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/search_text: %s", err)
        connection.send_error(msg["id"], "api_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/ai_series_lookup",
        vol.Required("book_id"): vol.Coerce(int),
    }
)
@websocket_api.async_response
async def ws_books_ai_series_lookup(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Look up book series suggestions using AI Task platform."""
    try:
        db = _get_db(hass)
        book_id = msg.get("book_id")
        if book_id is None:
            connection.send_error(
                msg["id"], "invalid_format", "book_id is required"
            )
            return

        book = await hass.async_add_executor_job(db.get_book, book_id)
        if book is None:
            connection.send_error(
                msg["id"], "not_found", f"Book with id {book_id} not found"
            )
            return

        result = await async_ai_lookup_series(hass, book["title"], book["author"])
        connection.send_result(msg["id"], result)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/ai_series_lookup: %s", err)
        connection.send_error(msg["id"], "ai_task_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/backfill_covers",
    }
)
@websocket_api.async_response
async def ws_books_backfill_covers(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Find and set missing cover URLs for existing books without covers."""
    result_sent = False
    try:
        db = _get_db(hass)
        api_key = _get_google_api_key(hass)
        books_without_cover = await hass.async_add_executor_job(
            db.get_books_without_cover
        )

        connection.send_result(msg["id"])
        result_sent = True

        total = len(books_without_cover)
        checked = 0
        updated = 0
        skipped_no_isbn = 0

        if total == 0:
            connection.send_event(
                msg["id"],
                {
                    "checked": 0,
                    "total": 0,
                    "updated": 0,
                    "skipped_no_isbn": 0,
                    "done": True,
                },
            )
            return

        for i, book in enumerate(books_without_cover):
            isbn = (book.get("isbn") or "").strip()
            if not isbn:
                skipped_no_isbn += 1
            else:
                if i > 0:
                    await asyncio.sleep(0.3)

                checked += 1
                cover_url = await async_find_cover_url(hass, isbn, google_api_key=api_key)
                if cover_url:
                    await hass.async_add_executor_job(
                        partial(db.update_book, book["id"], cover_url=cover_url)
                    )
                    updated += 1

            connection.send_event(
                msg["id"],
                {
                    "checked": checked,
                    "total": total,
                    "updated": updated,
                    "done": False,
                },
            )

        connection.send_event(
            msg["id"],
            {
                "checked": checked,
                "total": total,
                "updated": updated,
                "skipped_no_isbn": skipped_no_isbn,
                "done": True,
            },
        )
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/backfill_covers: %s", err)
        if result_sent:
            connection.send_event(
                msg["id"],
                {
                    "error": str(err),
                    "done": True,
                },
            )
        else:
            connection.send_error(msg["id"], "api_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/books/upload_cover",
        vol.Required("book_id"): vol.Coerce(int),
        vol.Required("image_data"): vol.All(cv.string, vol.Strip),
    }
)
@websocket_api.async_response
async def ws_books_upload_cover(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Upload and set a cover image for a book."""
    try:
        db = _get_db(hass)
        book_id = msg["book_id"]
        raw_image_data = msg["image_data"]

        # Limit payload size (~7MB base64 string length limit / ~5MB binary payload)
        if len(raw_image_data) > 7_000_000:
            connection.send_error(
                msg["id"], "invalid_format", "Image data exceeds maximum size limit"
            )
            return

        book = await hass.async_add_executor_job(db.get_book, book_id)
        if book is None:
            connection.send_error(
                msg["id"], "not_found", f"Book with id {book_id} not found"
            )
            return

        try:
            image_bytes = base64.b64decode(raw_image_data)
        except Exception as err:
            connection.send_error(
                msg["id"], "invalid_format", f"Invalid base64 image data: {err}"
            )
            return

        covers_dir = hass.config.path(COVERS_DIR_NAME)
        filename = await hass.async_add_executor_job(
            _save_cover_file, covers_dir, book_id, image_bytes
        )

        cover_url = f"{COVERS_URL_BASE}/{filename}"
        updated = await hass.async_add_executor_job(
            db.update_book, book_id, None, None, None, None, None, cover_url
        )

        # Remove the previous cover file now that the new one is saved and
        # the DB points at it - otherwise every retake/replace leaves an
        # orphaned file behind (unique filenames per upload mean the old
        # one is never reused on its own).
        await hass.async_add_executor_job(
            _delete_cover_file_if_local, covers_dir, book["cover_url"]
        )

        connection.send_result(msg["id"], updated)
    except Exception as err:
        _LOGGER.error("Error in library_tracker/books/upload_cover: %s", err)
        connection.send_error(msg["id"], "upload_error", str(err))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "library_tracker/version",
    }
)
@websocket_api.async_response
async def ws_version(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Report the installed integration version, read from manifest.json.

    Lets the panel show a version number without hardcoding it separately
    from manifest.json (single source of truth).
    """
    try:
        integration = await async_get_integration(hass, DOMAIN)
        connection.send_result(msg["id"], {"version": str(integration.version)})
    except Exception as err:
        _LOGGER.error("Error in library_tracker/version: %s", err)
        connection.send_error(msg["id"], "version_error", str(err))


def async_register_websocket_commands(hass: HomeAssistant) -> None:
    """Register custom WebSocket commands for Library Tracker."""
    if hass.data.get(DOMAIN, {}).get("ws_commands_registered"):
        return

    websocket_api.async_register_command(hass, ws_books_list)
    websocket_api.async_register_command(hass, ws_books_check_duplicates)
    websocket_api.async_register_command(hass, ws_books_list_duplicates)
    websocket_api.async_register_command(hass, ws_books_add)
    websocket_api.async_register_command(hass, ws_books_list_by_series)
    websocket_api.async_register_command(hass, ws_books_update)
    websocket_api.async_register_command(hass, ws_books_delete)
    websocket_api.async_register_command(hass, ws_authors_list)
    websocket_api.async_register_command(hass, ws_authors_set_favorite)
    websocket_api.async_register_command(hass, ws_authors_set_rating)
    websocket_api.async_register_command(hass, ws_author_releases_list)
    websocket_api.async_register_command(hass, ws_author_releases_ignore)
    websocket_api.async_register_command(hass, ws_lookup_isbn)
    websocket_api.async_register_command(hass, ws_books_search_text)
    websocket_api.async_register_command(hass, ws_books_ai_series_lookup)
    websocket_api.async_register_command(hass, ws_books_backfill_covers)
    websocket_api.async_register_command(hass, ws_books_upload_cover)
    websocket_api.async_register_command(hass, ws_version)

    hass.data.setdefault(DOMAIN, {})["ws_commands_registered"] = True
