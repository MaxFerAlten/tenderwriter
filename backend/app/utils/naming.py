import re


def sanitize_name(name: str) -> str:
    """Sanitize a name for use in a file path."""
    if not name:
        return "unnamed"
    # Remove non-alphanumeric characters and replace spaces with underscores
    sanitized = re.sub(r"[^\w\s-]", "", name).strip().replace(" ", "_")
    return sanitized or "unnamed"


def get_structured_minio_path(
    user_prefix: str,
    tender_title: str,
    tender_id: int,
    section_title: str = None,
    section_id: int = None,
    is_upload: bool = False,
    filename: str = None,
    document_id: int | None = None,
) -> str:
    """Generate a structured MinIO path for documents, nested under user.

    The project folder is always based on the Tender (Project) info.
    Uploads are namespaced by document_id so same-named files do not
    overwrite each other.
    """
    project_folder = f"{sanitize_name(tender_title)}_{tender_id}"
    base_path = f"tenders/{sanitize_name(user_prefix)}/{project_folder}"

    if is_upload:
        folder = "uploaded"
        if filename:
            if document_id is not None:
                return f"{base_path}/{folder}/{document_id}/{filename}"
            return f"{base_path}/{folder}/{filename}"
        return f"{base_path}/{folder}"

    if section_title and section_id:
        return f"{base_path}/proposal_documents/{sanitize_name(section_title)}_{section_id}.docx"

    return f"{base_path}/proposal_documents"


def get_tender_upload_path(
    user_prefix: str, tender_title: str, tender_id: int, filename: str,
    document_id: int | None = None,
) -> str:
    """Generate a structured MinIO path for tender uploads (Legacy wrapper)."""
    return get_structured_minio_path(
        user_prefix=user_prefix,
        tender_title=tender_title,
        tender_id=tender_id,
        is_upload=True,
        filename=filename,
        document_id=document_id,
    )
