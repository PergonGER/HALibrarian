"""Tests for WebSocket API in HA Library Tracker."""

from __future__ import annotations

import inspect
import tempfile
from pathlib import Path
from typing import Generator
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.core import HomeAssistant

from custom_components.library_tracker.const import DOMAIN
from custom_components.library_tracker.db import LibraryTrackerDatabase
from custom_components.library_tracker.websocket_api import (
    async_register_websocket_commands,
    ws_author_releases_ignore,
    ws_author_releases_list,
    ws_authors_list,
    ws_authors_set_favorite,
    ws_authors_set_rating,
    ws_books_add,
    ws_books_backfill_covers,
    ws_books_check_duplicates,
    ws_books_delete,
    ws_books_list,
    ws_books_list_duplicates,
    ws_books_search_text,
    ws_books_update,
    ws_books_upload_cover,
    ws_lookup_isbn,
)


@pytest.fixture
def mock_hass() -> Generator[HomeAssistant, None, None]:
    """Fixture for mock HomeAssistant object with database initialized."""
    hass = MagicMock(spec=HomeAssistant)
    hass.data = {}
    hass.config = MagicMock()

    with tempfile.TemporaryDirectory() as tmpdir:
        hass.config.path.side_effect = lambda *args: str(Path(tmpdir) / Path(*args)) if args else tmpdir
        db_path = str(Path(tmpdir) / "test.db")
        db = LibraryTrackerDatabase(db_path)
        db.init_db()

        hass.data[DOMAIN] = {"db": db}

        async def async_add_executor_job(target, *args, **kwargs):
            return target(*args, **kwargs)

        hass.async_add_executor_job = AsyncMock(side_effect=async_add_executor_job)
        hass.config_entries.async_entries.return_value = []
        yield hass


def test_async_register_websocket_commands(mock_hass: HomeAssistant) -> None:
    """Test registration of custom WebSocket commands."""
    with patch(
        "homeassistant.components.websocket_api.async_register_command"
    ) as mock_register:
        async_register_websocket_commands(mock_hass)
        assert mock_register.call_count == 18
        assert mock_hass.data[DOMAIN]["ws_commands_registered"] is True

        # Second call should be a no-op
        mock_register.reset_mock()
        async_register_websocket_commands(mock_hass)
        mock_register.assert_not_called()


@pytest.mark.asyncio
async def test_ws_books_add_and_list(mock_hass: HomeAssistant) -> None:
    """Test adding a book and listing books via WebSocket handlers."""
    conn = MagicMock()

    # Add book
    add_msg = {
        "id": 1,
        "type": "library_tracker/books/add",
        "isbn": "9780131103627",
        "title": "The C Programming Language",
        "author": "Kernighan & Ritchie",
        "status": "gelesen",
        "rating": 5,
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_msg)
    conn.send_result.assert_called_once()
    result_book = conn.send_result.call_args[0][1]
    assert result_book["title"] == "The C Programming Language"
    assert result_book["rating"] == 5

    # List books
    conn.reset_mock()
    list_msg = {"id": 2, "type": "library_tracker/books/list", "status": "gelesen"}
    await inspect.unwrap(ws_books_list)(mock_hass, conn, list_msg)
    conn.send_result.assert_called_once()
    books = conn.send_result.call_args[0][1]
    assert len(books) == 1
    assert books[0]["isbn"] == "9780131103627"


@pytest.mark.asyncio
async def test_ws_books_check_and_list_duplicates(mock_hass: HomeAssistant) -> None:
    """Test check_duplicates and list_duplicates WebSocket handlers."""
    conn = MagicMock()

    # Add initial book
    add_msg = {
        "id": 1,
        "type": "library_tracker/books/add",
        "isbn": "9780131103627",
        "title": "The C Programming Language",
        "author": "Kernighan",
        "status": "gelesen",
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_msg)

    # Check duplicates matching ISBN
    conn.reset_mock()
    check_msg = {
        "id": 2,
        "type": "library_tracker/books/check_duplicates",
        "isbn": "9780131103627",
        "title": "Some Other Title",
        "author": "Some Other Author",
    }
    await inspect.unwrap(ws_books_check_duplicates)(mock_hass, conn, check_msg)
    conn.send_result.assert_called_once()
    dups = conn.send_result.call_args[0][1]
    assert len(dups) == 1
    assert dups[0]["isbn"] == "9780131103627"

    # List duplicates (none yet)
    conn.reset_mock()
    list_dup_msg = {"id": 3, "type": "library_tracker/books/list_duplicates"}
    await inspect.unwrap(ws_books_list_duplicates)(mock_hass, conn, list_dup_msg)
    conn.send_result.assert_called_once()
    assert conn.send_result.call_args[0][1] == []

    # Add duplicate book
    conn.reset_mock()
    add_dup_msg = {
        "id": 4,
        "type": "library_tracker/books/add",
        "isbn": "9780131103627",
        "title": "The C Programming Language Copy 2",
        "author": "Kernighan",
        "status": "ungelesen",
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_dup_msg)

    # List duplicates (now returns both)
    conn.reset_mock()
    await inspect.unwrap(ws_books_list_duplicates)(mock_hass, conn, list_dup_msg)
    conn.send_result.assert_called_once()
    dup_list = conn.send_result.call_args[0][1]
    assert len(dup_list) == 2


@pytest.mark.asyncio
async def test_ws_books_update_and_delete(mock_hass: HomeAssistant) -> None:
    """Test updating and deleting a book via WebSocket handlers."""
    conn = MagicMock()

    # First add a book
    add_msg = {
        "id": 1,
        "type": "library_tracker/books/add",
        "isbn": "12345",
        "title": "Initial Title",
        "author": "Initial Author",
        "status": "ungelesen",
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_msg)
    book_id = conn.send_result.call_args[0][1]["id"]

    # Update book
    conn.reset_mock()
    update_msg = {
        "id": 2,
        "type": "library_tracker/books/update",
        "book_id": book_id,
        "status": "gelesen",
        "rating": 4,
    }
    await inspect.unwrap(ws_books_update)(mock_hass, conn, update_msg)
    conn.send_result.assert_called_once()
    updated = conn.send_result.call_args[0][1]
    assert updated["status"] == "gelesen"
    assert updated["rating"] == 4

    # Delete book
    conn.reset_mock()
    delete_msg = {
        "id": 3,
        "type": "library_tracker/books/delete",
        "book_id": book_id,
    }
    await inspect.unwrap(ws_books_delete)(mock_hass, conn, delete_msg)
    conn.send_result.assert_called_once()
    assert conn.send_result.call_args[0][1] == {"success": True, "id": book_id}


@pytest.mark.asyncio
async def test_ws_authors_list_and_favorite(mock_hass: HomeAssistant) -> None:
    """Test listing authors and toggling favorite status via WebSocket handlers."""
    conn = MagicMock()

    # Add book to auto-create author
    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/add",
            "isbn": "111",
            "title": "Book 1",
            "author": "Famous Author",
            "status": "gelesen",
        },
    )

    # List authors
    conn.reset_mock()
    await inspect.unwrap(ws_authors_list)(
        mock_hass, conn, {"id": 2, "type": "library_tracker/authors/list"}
    )
    conn.send_result.assert_called_once()
    authors = conn.send_result.call_args[0][1]
    assert len(authors) == 1
    author_id = authors[0]["id"]
    assert authors[0]["is_favorite"] is False

    # Set favorite
    conn.reset_mock()
    await inspect.unwrap(ws_authors_set_favorite)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/authors/set_favorite",
            "author_id": author_id,
            "is_favorite": True,
        },
    )
    conn.send_result.assert_called_once()
    updated_author = conn.send_result.call_args[0][1]
    assert updated_author["is_favorite"] is True


@pytest.mark.asyncio
async def test_ws_authors_set_rating(mock_hass: HomeAssistant) -> None:
    """Test setting author rating via WebSocket handler."""
    conn = MagicMock()

    # Add book to auto-create author
    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/add",
            "isbn": "111",
            "title": "Book 1",
            "author": "Famous Author",
            "status": "gelesen",
        },
    )

    # Get author id
    conn.reset_mock()
    await inspect.unwrap(ws_authors_list)(
        mock_hass, conn, {"id": 2, "type": "library_tracker/authors/list"}
    )
    authors = conn.send_result.call_args[0][1]
    author_id = authors[0]["id"]

    # Set rating to 4
    conn.reset_mock()
    await inspect.unwrap(ws_authors_set_rating)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/authors/set_rating",
            "author_id": author_id,
            "rating": 4,
        },
    )
    conn.send_result.assert_called_once()
    updated_author = conn.send_result.call_args[0][1]
    assert updated_author["rating"] == 4

    # Clear rating
    conn.reset_mock()
    await inspect.unwrap(ws_authors_set_rating)(
        mock_hass,
        conn,
        {
            "id": 4,
            "type": "library_tracker/authors/set_rating",
            "author_id": author_id,
            "rating": None,
        },
    )
    conn.send_result.assert_called_once()
    updated_author = conn.send_result.call_args[0][1]
    assert updated_author["rating"] is None

    # Error case: unknown author_id
    conn.reset_mock()
    await inspect.unwrap(ws_authors_set_rating)(
        mock_hass,
        conn,
        {
            "id": 5,
            "type": "library_tracker/authors/set_rating",
            "author_id": 999,
            "rating": 3,
        },
    )
    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "not_found"

    # Error case: missing author_id
    conn.reset_mock()
    await inspect.unwrap(ws_authors_set_rating)(
        mock_hass,
        conn,
        {
            "id": 6,
            "type": "library_tracker/authors/set_rating",
            "rating": 3,
        },
    )
    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "invalid_format"


@pytest.mark.asyncio
async def test_ws_author_releases_list_and_ignore(mock_hass: HomeAssistant) -> None:
    """Test listing and ignoring author release recommendations via WebSocket."""
    db: LibraryTrackerDatabase = mock_hass.data[DOMAIN]["db"]
    db.add_book(isbn="111", title="Book 1", author_name="Famous Author", status="gelesen")
    author_id = db.get_authors()[0]["id"]
    db.record_author_notification(author_id, "New Book", "222")

    conn = MagicMock()

    # List recommendations
    await inspect.unwrap(ws_author_releases_list)(
        mock_hass, conn, {"id": 1, "type": "library_tracker/author_releases/list"}
    )
    conn.send_result.assert_called_once()
    recommendations = conn.send_result.call_args[0][1]
    assert len(recommendations) == 1
    assert recommendations[0]["title"] == "New Book"
    notification_id = recommendations[0]["id"]

    # Ignore it
    conn.reset_mock()
    await inspect.unwrap(ws_author_releases_ignore)(
        mock_hass,
        conn,
        {
            "id": 2,
            "type": "library_tracker/author_releases/ignore",
            "notification_id": notification_id,
        },
    )
    conn.send_result.assert_called_once()
    assert conn.send_result.call_args[0][1] == {"success": True}

    # List again - should be empty now
    conn.reset_mock()
    await inspect.unwrap(ws_author_releases_list)(
        mock_hass, conn, {"id": 3, "type": "library_tracker/author_releases/list"}
    )
    assert conn.send_result.call_args[0][1] == []

    # Error case: unknown notification_id
    conn.reset_mock()
    await inspect.unwrap(ws_author_releases_ignore)(
        mock_hass,
        conn,
        {
            "id": 4,
            "type": "library_tracker/author_releases/ignore",
            "notification_id": notification_id + 999,
        },
    )
    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "not_found"


@pytest.mark.asyncio
async def test_ws_books_list_by_series(mock_hass: HomeAssistant) -> None:
    """Test listing books by series via WebSocket handler."""
    conn = MagicMock()

    # Add 2 books in same series
    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/add",
            "isbn": "111",
            "title": "Series Vol 1",
            "author": "Author A",
            "status": "gelesen",
            "series_id": "series_test",
            "series_order": 1,
        },
    )
    b1_id = conn.send_result.call_args[0][1]["id"]

    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 2,
            "type": "library_tracker/books/add",
            "isbn": "222",
            "title": "Series Vol 2",
            "author": "Author A",
            "status": "ungelesen",
            "series_id": "series_test",
            "series_order": 2,
        },
    )
    b2_id = conn.send_result.call_args[0][1]["id"]

    # List all in series
    conn.reset_mock()
    from custom_components.library_tracker.websocket_api import ws_books_list_by_series

    await inspect.unwrap(ws_books_list_by_series)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/books/list_by_series",
            "series_id": "series_test",
        },
    )
    conn.send_result.assert_called_once()
    series_books = conn.send_result.call_args[0][1]
    assert len(series_books) == 2
    assert series_books[0]["id"] == b1_id
    assert series_books[1]["id"] == b2_id

    # List with exclude_book_id
    conn.reset_mock()
    await inspect.unwrap(ws_books_list_by_series)(
        mock_hass,
        conn,
        {
            "id": 4,
            "type": "library_tracker/books/list_by_series",
            "series_id": "series_test",
            "exclude_book_id": b1_id,
        },
    )
    conn.send_result.assert_called_once()
    series_books_filtered = conn.send_result.call_args[0][1]
    assert len(series_books_filtered) == 1
    assert series_books_filtered[0]["id"] == b2_id


@pytest.mark.asyncio
async def test_ws_lookup_isbn(mock_hass: HomeAssistant) -> None:
    """Test lookup_isbn WebSocket handler."""
    conn = MagicMock()

    fake_metadata = {
        "isbn": "9780131103627",
        "title": "The C Programming Language",
        "author": "Brian W. Kernighan",
        "published_date": "1988",
        "cover_url": "https://example.com/cover.jpg",
        "source": "google_books",
    }

    with patch(
        "custom_components.library_tracker.websocket_api.async_lookup_isbn",
        return_value=fake_metadata,
    ):
        await inspect.unwrap(ws_lookup_isbn)(
            mock_hass,
            conn,
            {"id": 1, "type": "library_tracker/lookup_isbn", "isbn": "9780131103627"},
        )

    conn.send_result.assert_called_once_with(1, fake_metadata)

    # Test lookup_isbn when not found
    conn.reset_mock()
    with patch(
        "custom_components.library_tracker.websocket_api.async_lookup_isbn",
        return_value=None,
    ):
        await inspect.unwrap(ws_lookup_isbn)(
            mock_hass,
            conn,
            {"id": 2, "type": "library_tracker/lookup_isbn", "isbn": "0000000000"},
        )

    conn.send_error.assert_called_once()


@pytest.mark.asyncio
async def test_ws_books_search_text(mock_hass: HomeAssistant) -> None:
    """Test search_text WebSocket handler."""
    conn = MagicMock()

    fake_results = [
        {
            "isbn": "9783462033748",
            "title": "Der Schwarm",
            "author": "Frank Schätzing",
            "published_date": "2004",
            "cover_url": "https://books.google.com/schwarm.jpg",
            "series_id": None,
            "series_order": None,
            "source": "google_books",
        }
    ]

    with (
        patch(
            "custom_components.library_tracker.websocket_api.async_get_clientsession",
            return_value=MagicMock(),
        ),
        patch(
            "custom_components.library_tracker.websocket_api.async_search_books_by_text",
            return_value=fake_results,
        ),
    ):
        await inspect.unwrap(ws_books_search_text)(
            mock_hass,
            conn,
            {
                "id": 1,
                "type": "library_tracker/books/search_text",
                "query": "Schwarm",
            },
        )

    conn.send_result.assert_called_once_with(1, fake_results)


@pytest.mark.asyncio
async def test_ws_books_ai_series_lookup_success(mock_hass: HomeAssistant) -> None:
    """Test ws_books_ai_series_lookup WebSocket handler on success."""
    conn = MagicMock()

    # First add a book
    add_msg = {
        "id": 1,
        "type": "library_tracker/books/add",
        "isbn": "9783551551672",
        "title": "Harry Potter 1",
        "author": "J.K. Rowling",
        "status": "ungelesen",
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_msg)
    book_id = conn.send_result.call_args[0][1]["id"]

    conn.reset_mock()
    fake_ai_res = {
        "is_series": True,
        "series_name": "Harry Potter",
        "books": [{"title": "Harry Potter 1", "order": 1}],
    }

    from custom_components.library_tracker.websocket_api import (
        ws_books_ai_series_lookup,
    )

    with patch(
        "custom_components.library_tracker.websocket_api.async_ai_lookup_series",
        return_value=fake_ai_res,
    ):
        await inspect.unwrap(ws_books_ai_series_lookup)(
            mock_hass,
            conn,
            {
                "id": 2,
                "type": "library_tracker/books/ai_series_lookup",
                "book_id": book_id,
            },
        )

    conn.send_result.assert_called_once_with(2, fake_ai_res)


@pytest.mark.asyncio
async def test_ws_books_ai_series_lookup_not_found_and_error(
    mock_hass: HomeAssistant,
) -> None:
    """Test ws_books_ai_series_lookup WebSocket handler error scenarios."""
    conn = MagicMock()
    from custom_components.library_tracker.websocket_api import (
        ws_books_ai_series_lookup,
    )

    # Book not found
    await inspect.unwrap(ws_books_ai_series_lookup)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/ai_series_lookup",
            "book_id": 9999,
        },
    )
    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "not_found"

    # AI lookup error
    # First add book
    conn.reset_mock()
    add_msg = {
        "id": 2,
        "type": "library_tracker/books/add",
        "isbn": "1111",
        "title": "Test Title",
        "author": "Test Author",
        "status": "ungelesen",
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_msg)
    book_id = conn.send_result.call_args[0][1]["id"]

    conn.reset_mock()
    with patch(
        "custom_components.library_tracker.websocket_api.async_ai_lookup_series",
        side_effect=RuntimeError("AI Task Failed"),
    ):
        await inspect.unwrap(ws_books_ai_series_lookup)(
            mock_hass,
            conn,
            {
                "id": 3,
                "type": "library_tracker/books/ai_series_lookup",
                "book_id": book_id,
            },
        )

    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "ai_task_error"


@pytest.mark.asyncio
async def test_ws_books_backfill_covers(mock_hass: HomeAssistant) -> None:
    """Test backfill_covers WebSocket command."""
    conn = MagicMock()

    # 1. Add book with ISBN and no cover (cover will be found)
    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/add",
            "isbn": "9781111111111",
            "title": "Book 1",
            "author": "Author 1",
            "status": "ungelesen",
            "cover_url": "",
        },
    )
    b1_id = conn.send_result.call_args[0][1]["id"]

    # 2. Add book with ISBN and no cover (no cover found)
    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 2,
            "type": "library_tracker/books/add",
            "isbn": "9782222222222",
            "title": "Book 2",
            "author": "Author 2",
            "status": "ungelesen",
            "cover_url": "",
        },
    )

    # 3. Add book with empty ISBN and no cover (skipped)
    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/books/add",
            "isbn": "",
            "title": "Book 3",
            "author": "Author 3",
            "status": "ungelesen",
            "cover_url": "",
        },
    )

    # 4. Add book with existing cover (not processed)
    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 4,
            "type": "library_tracker/books/add",
            "isbn": "9784444444444",
            "title": "Book 4",
            "author": "Author 4",
            "status": "gelesen",
            "cover_url": "https://example.com/existing.jpg",
        },
    )

    async def mock_find_cover(hass, isbn, google_api_key=None):
        if isbn == "9781111111111":
            return "https://example.com/found_cover.jpg"
        return None

    conn.reset_mock()
    with (
        patch(
            "custom_components.library_tracker.websocket_api.async_find_cover_url",
            side_effect=mock_find_cover,
        ),
        patch("asyncio.sleep", AsyncMock()),
    ):
        await inspect.unwrap(ws_books_backfill_covers)(
            mock_hass,
            conn,
            {"id": 10, "type": "library_tracker/books/backfill_covers"},
        )

    # Subscription start confirmed
    conn.send_result.assert_called_once_with(10)

    # Events sent: 3 progress events + 1 final done event
    assert conn.send_event.call_count == 4

    # Check progress events (Books without cover are processed in ID DESC order: Book 3, Book 2, Book 1)
    conn.send_event.assert_any_call(
        10, {"checked": 0, "total": 3, "updated": 0, "done": False}
    )
    conn.send_event.assert_any_call(
        10, {"checked": 1, "total": 3, "updated": 0, "done": False}
    )
    conn.send_event.assert_any_call(
        10, {"checked": 2, "total": 3, "updated": 1, "done": False}
    )

    # Final event
    final_event = conn.send_event.call_args_list[-1][0]
    assert final_event == (
        10,
        {
            "checked": 2,
            "total": 3,
            "updated": 1,
            "skipped_no_isbn": 1,
            "done": True,
        },
    )


@pytest.mark.asyncio
async def test_ws_books_upload_cover_success(mock_hass: HomeAssistant) -> None:
    """Test ws_books_upload_cover WebSocket handler on success."""
    import base64
    from custom_components.library_tracker.const import COVERS_DIR_NAME, COVERS_URL_BASE

    conn = MagicMock()

    # Add book
    add_msg = {
        "id": 1,
        "type": "library_tracker/books/add",
        "isbn": "9781234567890",
        "title": "Photo Cover Book",
        "author": "Photo Author",
        "status": "ungelesen",
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_msg)
    book_id = conn.send_result.call_args[0][1]["id"]

    # Prepare dummy image base64 (e.g. "hello world")
    raw_bytes = b"fake-jpeg-image-bytes"
    base64_str = base64.b64encode(raw_bytes).decode("utf-8")

    # Call upload_cover
    conn.reset_mock()
    upload_msg = {
        "id": 2,
        "type": "library_tracker/books/upload_cover",
        "book_id": book_id,
        "image_data": base64_str,
    }
    await inspect.unwrap(ws_books_upload_cover)(mock_hass, conn, upload_msg)

    conn.send_result.assert_called_once()
    result_book = conn.send_result.call_args[0][1]
    assert result_book["id"] == book_id
    assert result_book["cover_url"].startswith(f"{COVERS_URL_BASE}/{book_id}_")

    # Verify file was written to disk
    filename = result_book["cover_url"].replace(f"{COVERS_URL_BASE}/", "")
    saved_file_path = Path(mock_hass.config.path(COVERS_DIR_NAME)) / filename
    assert saved_file_path.exists()
    assert saved_file_path.read_bytes() == raw_bytes


@pytest.mark.asyncio
async def test_ws_books_upload_cover_removes_previous_file(
    mock_hass: HomeAssistant,
) -> None:
    """Re-uploading a cover must delete the previous local file, not just
    leave it behind - every upload gets a unique filename (for cache-
    busting), so without cleanup every retake/replace would orphan the
    old one on disk forever.
    """
    import base64
    from custom_components.library_tracker.const import COVERS_DIR_NAME, COVERS_URL_BASE

    conn = MagicMock()

    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/add",
            "isbn": "9781234567892",
            "title": "Book With Replaced Cover",
            "author": "Author",
            "status": "ungelesen",
        },
    )
    book_id = conn.send_result.call_args[0][1]["id"]

    covers_dir = Path(mock_hass.config.path(COVERS_DIR_NAME))

    conn.reset_mock()
    await inspect.unwrap(ws_books_upload_cover)(
        mock_hass,
        conn,
        {
            "id": 2,
            "type": "library_tracker/books/upload_cover",
            "book_id": book_id,
            "image_data": base64.b64encode(b"first-photo").decode("utf-8"),
        },
    )
    first_cover_url = conn.send_result.call_args[0][1]["cover_url"]
    first_file = covers_dir / first_cover_url.replace(f"{COVERS_URL_BASE}/", "")
    assert first_file.exists()

    conn.reset_mock()
    await inspect.unwrap(ws_books_upload_cover)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/books/upload_cover",
            "book_id": book_id,
            "image_data": base64.b64encode(b"second-photo").decode("utf-8"),
        },
    )
    second_cover_url = conn.send_result.call_args[0][1]["cover_url"]
    second_file = covers_dir / second_cover_url.replace(f"{COVERS_URL_BASE}/", "")

    assert second_cover_url != first_cover_url
    assert second_file.exists()
    assert not first_file.exists(), "old cover file must be removed on replace"


@pytest.mark.asyncio
async def test_ws_books_delete_removes_local_cover_file(
    mock_hass: HomeAssistant,
) -> None:
    """Deleting a book must also delete its locally uploaded cover file,
    not just the DB row - otherwise every deleted book with a camera
    cover leaves an orphaned file behind.
    """
    import base64
    from custom_components.library_tracker.const import COVERS_DIR_NAME, COVERS_URL_BASE

    conn = MagicMock()

    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/add",
            "isbn": "9781234567893",
            "title": "Book To Delete",
            "author": "Author",
            "status": "ungelesen",
        },
    )
    book_id = conn.send_result.call_args[0][1]["id"]

    conn.reset_mock()
    await inspect.unwrap(ws_books_upload_cover)(
        mock_hass,
        conn,
        {
            "id": 2,
            "type": "library_tracker/books/upload_cover",
            "book_id": book_id,
            "image_data": base64.b64encode(b"photo-to-be-orphaned").decode("utf-8"),
        },
    )
    cover_url = conn.send_result.call_args[0][1]["cover_url"]
    covers_dir = Path(mock_hass.config.path(COVERS_DIR_NAME))
    cover_file = covers_dir / cover_url.replace(f"{COVERS_URL_BASE}/", "")
    assert cover_file.exists()

    conn.reset_mock()
    await inspect.unwrap(ws_books_delete)(
        mock_hass,
        conn,
        {"id": 3, "type": "library_tracker/books/delete", "book_id": book_id},
    )
    conn.send_result.assert_called_once_with(3, {"success": True, "id": book_id})
    assert not cover_file.exists(), "cover file must be removed when its book is deleted"


async def _add_book_with_uploaded_cover(
    mock_hass: HomeAssistant, conn: MagicMock, isbn: str, title: str
) -> tuple[int, Path]:
    """Helper: add a book, upload a local cover file, return (book_id, file)."""
    import base64

    from custom_components.library_tracker.const import COVERS_DIR_NAME, COVERS_URL_BASE

    await inspect.unwrap(ws_books_add)(
        mock_hass,
        conn,
        {
            "id": 1,
            "type": "library_tracker/books/add",
            "isbn": isbn,
            "title": title,
            "author": "Author",
            "status": "ungelesen",
        },
    )
    book_id = conn.send_result.call_args[0][1]["id"]

    conn.reset_mock()
    await inspect.unwrap(ws_books_upload_cover)(
        mock_hass,
        conn,
        {
            "id": 2,
            "type": "library_tracker/books/upload_cover",
            "book_id": book_id,
            "image_data": base64.b64encode(b"cover-bytes").decode("utf-8"),
        },
    )
    cover_url = conn.send_result.call_args[0][1]["cover_url"]
    covers_dir = Path(mock_hass.config.path(COVERS_DIR_NAME))
    cover_file = covers_dir / cover_url.replace(f"{COVERS_URL_BASE}/", "")
    assert cover_file.exists()
    return book_id, cover_file


@pytest.mark.asyncio
async def test_ws_books_update_cover_changed_removes_old_file(
    mock_hass: HomeAssistant,
) -> None:
    """Changing cover_url to a remote URL must remove the old local file."""
    conn = MagicMock()
    book_id, cover_file = await _add_book_with_uploaded_cover(
        mock_hass, conn, "9781111111001", "Cover Change"
    )

    conn.reset_mock()
    await inspect.unwrap(ws_books_update)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/books/update",
            "book_id": book_id,
            "cover_url": "https://covers.example.com/new-cover.jpg",
        },
    )
    conn.send_result.assert_called_once()
    assert not cover_file.exists(), "old local cover must be removed when cover_url changes"


@pytest.mark.asyncio
async def test_ws_books_update_cover_cleared_removes_old_file(
    mock_hass: HomeAssistant,
) -> None:
    """Clearing cover_url (empty string) must remove the old local file."""
    conn = MagicMock()
    book_id, cover_file = await _add_book_with_uploaded_cover(
        mock_hass, conn, "9781111111002", "Cover Cleared"
    )

    conn.reset_mock()
    await inspect.unwrap(ws_books_update)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/books/update",
            "book_id": book_id,
            "cover_url": "",
        },
    )
    conn.send_result.assert_called_once()
    assert not cover_file.exists(), "old local cover must be removed when cover_url is cleared"


@pytest.mark.asyncio
async def test_ws_books_update_cover_unchanged_keeps_file(
    mock_hass: HomeAssistant,
) -> None:
    """Re-sending the same cover_url (e.g. with another field changed)
    must NOT remove the file - it is still in use."""
    conn = MagicMock()
    from custom_components.library_tracker.const import COVERS_URL_BASE

    book_id, cover_file = await _add_book_with_uploaded_cover(
        mock_hass, conn, "9781111111003", "Cover Unchanged"
    )
    current_cover_url = f"{COVERS_URL_BASE}/{cover_file.name}"

    conn.reset_mock()
    await inspect.unwrap(ws_books_update)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/books/update",
            "book_id": book_id,
            "status": "gelesen",
            "cover_url": current_cover_url,
        },
    )
    conn.send_result.assert_called_once()
    assert cover_file.exists(), "unchanged cover_url must not delete the local file"


@pytest.mark.asyncio
async def test_ws_books_update_without_cover_url_keeps_file(
    mock_hass: HomeAssistant,
) -> None:
    """An update that does not pass cover_url at all must not delete anything."""
    conn = MagicMock()
    book_id, cover_file = await _add_book_with_uploaded_cover(
        mock_hass, conn, "9781111111004", "Cover Not Passed"
    )

    conn.reset_mock()
    await inspect.unwrap(ws_books_update)(
        mock_hass,
        conn,
        {
            "id": 3,
            "type": "library_tracker/books/update",
            "book_id": book_id,
            "status": "gelesen",
        },
    )
    conn.send_result.assert_called_once()
    assert cover_file.exists(), "update without cover_url must not delete the local file"


@pytest.mark.asyncio
async def test_ws_books_update_failure_keeps_file(mock_hass: HomeAssistant) -> None:
    """If the update fails, the old local cover file must stay - the new
    cover_url was never persisted, so deleting would orphan the book."""
    conn = MagicMock()
    book_id, cover_file = await _add_book_with_uploaded_cover(
        mock_hass, conn, "9781111111005", "Cover Update Fails"
    )
    db = mock_hass.data[DOMAIN]["db"]

    conn.reset_mock()
    with patch.object(db, "update_book", side_effect=RuntimeError("db boom")):
        await inspect.unwrap(ws_books_update)(
            mock_hass,
            conn,
            {
                "id": 3,
                "type": "library_tracker/books/update",
                "book_id": book_id,
                "cover_url": "https://covers.example.com/new-cover.jpg",
            },
        )
    conn.send_error.assert_called_once()
    assert conn.send_result.call_count == 0
    assert cover_file.exists(), "failed update must not delete the local cover file"


@pytest.mark.asyncio
async def test_ws_books_upload_cover_errors(mock_hass: HomeAssistant) -> None:
    """Test ws_books_upload_cover error scenarios."""
    conn = MagicMock()

    # 1. Size limit exceeded (> 7,000,000 chars)
    upload_msg_oversized = {
        "id": 1,
        "type": "library_tracker/books/upload_cover",
        "book_id": 1,
        "image_data": "A" * 7_000_001,
    }
    await inspect.unwrap(ws_books_upload_cover)(mock_hass, conn, upload_msg_oversized)
    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "invalid_format"

    # 2. Book not found
    conn.reset_mock()
    upload_msg_not_found = {
        "id": 2,
        "type": "library_tracker/books/upload_cover",
        "book_id": 99999,
        "image_data": "SGVsbG8=",
    }
    await inspect.unwrap(ws_books_upload_cover)(mock_hass, conn, upload_msg_not_found)
    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "not_found"

    # 3. Invalid base64
    # First add a book
    conn.reset_mock()
    add_msg = {
        "id": 3,
        "type": "library_tracker/books/add",
        "isbn": "9781234567891",
        "title": "Book 2",
        "author": "Author 2",
        "status": "ungelesen",
    }
    await inspect.unwrap(ws_books_add)(mock_hass, conn, add_msg)
    book_id = conn.send_result.call_args[0][1]["id"]

    conn.reset_mock()
    upload_msg_invalid_b64 = {
        "id": 4,
        "type": "library_tracker/books/upload_cover",
        "book_id": book_id,
        "image_data": "!!!InvalidBase64!!!",
    }
    await inspect.unwrap(ws_books_upload_cover)(mock_hass, conn, upload_msg_invalid_b64)
    conn.send_error.assert_called_once()
    assert conn.send_error.call_args[0][1] == "invalid_format"


@pytest.mark.asyncio
async def test_ws_books_backfill_covers_empty(mock_hass: HomeAssistant) -> None:
    """Test backfill_covers WebSocket command when no books need covers."""
    conn = MagicMock()

    await inspect.unwrap(ws_books_backfill_covers)(
        mock_hass,
        conn,
        {"id": 11, "type": "library_tracker/books/backfill_covers"},
    )

    conn.send_result.assert_called_once_with(11)
    conn.send_event.assert_called_once_with(
        11,
        {
            "checked": 0,
            "total": 0,
            "updated": 0,
            "skipped_no_isbn": 0,
            "done": True,
        },
    )
