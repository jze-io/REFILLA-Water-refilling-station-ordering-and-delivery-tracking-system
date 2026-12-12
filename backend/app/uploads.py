"""
Saving uploaded photos safely (GCash receipts and proof-of-delivery photos).

Never trust an uploaded file. Before anything is saved we:
  1. limit its size, so nobody can fill the disk;
  2. open it with Pillow, which fails unless it really is an image;
  3. re-encode it as a fresh JPEG, which removes hidden metadata such as the
     GPS location phones store in photos, and anything hidden in the file;
  4. shrink very large photos, to save storage;
  5. store it under a random name, so file names can't be guessed or abused.

Where photos are stored depends on STORAGE_BACKEND (see config.py):
  - local:       files in UPLOAD_DIR (your PC, or a Docker volume)
  - vercel_blob: Vercel Blob *private* storage. Needed on Vercel, where the
                 disk is wiped after every request. Private means nobody can
                 open a photo by URL: it is only readable through our API.

Either way the database keeps only a key such as "receipts/3f2a....jpg", and
photos are served back through API endpoints that check who is asking.
"""

import io
import uuid
from pathlib import Path

from fastapi import UploadFile
from fastapi.responses import FileResponse, Response
from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import get_settings
from app.errors import AppError, NotFound

MAX_SIDE_PX = 1600            # longest side after resizing
JPEG_QUALITY = 85
# Refuse "decompression bombs": tiny files that expand into huge images.
Image.MAX_IMAGE_PIXELS = 40_000_000
# Photos never change once stored, so browsers may keep them for an hour.
PHOTO_HEADERS = {"Cache-Control": "private, max-age=3600"}


class InvalidUpload(AppError):
    status_code = 422


# ---------- Checking and cleaning the image ----------

async def _clean_jpeg(upload: UploadFile) -> bytes:
    """Read, validate, and re-encode an uploaded image as clean JPEG bytes."""
    max_mb = get_settings().upload_limit_mb
    data = await upload.read(max_mb * 1024 * 1024 + 1)
    if not data:
        raise InvalidUpload("The photo is empty")
    if len(data) > max_mb * 1024 * 1024:
        raise InvalidUpload(f"The photo is too large (max {max_mb} MB)")

    try:
        image = Image.open(io.BytesIO(data))
        image.load()  # actually decode it, not just read the header
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise InvalidUpload("That file is not a photo (use JPG, PNG or WebP)") from None

    image = ImageOps.exif_transpose(image)  # keep phone photos the right way up
    image = image.convert("RGB")            # JPEG has no transparency
    image.thumbnail((MAX_SIDE_PX, MAX_SIDE_PX))

    out = io.BytesIO()
    # No exif= argument: the saved file carries no metadata at all.
    image.save(out, "JPEG", quality=JPEG_QUALITY, optimize=True)
    return out.getvalue()


# ---------- Public functions used by the services and routers ----------

async def save_image(upload: UploadFile, folder: str) -> str:
    """Validate, clean and store an uploaded image. Returns its storage key."""
    jpeg = await _clean_jpeg(upload)
    key = f"{folder}/{uuid.uuid4().hex}.jpg"
    if get_settings().use_blob_storage:
        await _blob_put(key, jpeg)
    else:
        target = file_path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(jpeg)
    return key


def image_response(key: str) -> Response:
    """An HTTP response with the stored photo (the caller checks permissions)."""
    if get_settings().use_blob_storage:
        return Response(_blob_get(key), media_type="image/jpeg", headers=PHOTO_HEADERS)
    path = file_path(key)
    if not path.is_file():
        raise NotFound("Photo not found")
    return FileResponse(path, media_type="image/jpeg", headers=PHOTO_HEADERS)


def delete_file(key: str | None) -> None:
    """Remove a stored photo (used when saving the rest of a request fails)."""
    if not key:
        return
    if get_settings().use_blob_storage:
        _blob_delete(key)
    else:
        file_path(key).unlink(missing_ok=True)


# ---------- Local disk ----------

def upload_root() -> Path:
    return Path(get_settings().upload_dir).resolve()


def file_path(key: str) -> Path:
    """Absolute path of a locally stored upload (keys come only from our database)."""
    path = (upload_root() / key).resolve()
    # Defence in depth: never touch anything outside the upload folder.
    if upload_root() not in path.parents:
        raise InvalidUpload("Invalid file path")
    return path


# ---------- Vercel Blob (private store) ----------
# The `vercel` package is imported only when Blob storage is in use, and
# finds its credentials by itself: on Vercel from the connected Blob store
# (BLOB_STORE_ID + the request's OIDC token), elsewhere from
# BLOB_READ_WRITE_TOKEN. Tests replace these three functions with fakes.

async def _blob_put(key: str, data: bytes) -> None:
    from vercel.blob import put_blob

    await put_blob(key, data, access="private", content_type="image/jpeg")


def _blob_get(key: str) -> bytes:
    from vercel.blob import BlobNotFoundError
    from vercel.blob.sync import get_blob

    try:
        return get_blob(key, access="private").body
    except BlobNotFoundError:
        raise NotFound("Photo not found") from None


def _blob_delete(key: str) -> None:
    from vercel.blob.sync import delete_blob

    delete_blob(key)
