from __future__ import annotations

import csv
import io
import json
import re
from dataclasses import dataclass
from pathlib import Path

from docx import Document as DocxDocument
from openpyxl import load_workbook
from pypdf import PdfReader


@dataclass(slots=True)
class LoadedDocument:
    source_name: str
    source_type: str
    text: str
    metadata: dict


class DocumentLoader:
    TEXT_EXTENSIONS = {
        ".txt",
        ".md",
        ".markdown",
        ".log",
        ".py",
        ".js",
        ".ts",
        ".tsx",
        ".jsx",
        ".vue",
        ".html",
        ".css",
        ".sql",
    }
    JSON_EXTENSIONS = {".json"}
    CSV_EXTENSIONS = {".csv", ".tsv"}
    PDF_EXTENSIONS = {".pdf"}
    DOCX_EXTENSIONS = {".docx"}
    XLSX_EXTENSIONS = {".xlsx", ".xlsm"}

    def load_path(self, path: Path) -> LoadedDocument:
        data = path.read_bytes()
        return self.load_bytes(path.name, data, source_type="file", metadata={"absolute_path": str(path.resolve())})

    def load_bytes(self, file_name: str, data: bytes, source_type: str = "upload", metadata: dict | None = None) -> LoadedDocument:
        metadata = dict(metadata or {})
        suffix = Path(file_name).suffix.lower()

        if suffix in self.TEXT_EXTENSIONS:
            text = data.decode("utf-8", errors="ignore")
        elif suffix in self.JSON_EXTENSIONS:
            text = self._load_json(data)
        elif suffix in self.CSV_EXTENSIONS:
            text = self._load_csv(data, delimiter="\t" if suffix == ".tsv" else ",")
        elif suffix in self.PDF_EXTENSIONS:
            text = self._load_pdf(data)
        elif suffix in self.DOCX_EXTENSIONS:
            text = self._load_docx(data)
        elif suffix in self.XLSX_EXTENSIONS:
            text = self._load_xlsx(data)
        else:
            raise ValueError(f"暂不支持的文件格式: {suffix or '无扩展名'}")

        cleaned = self._normalize_text(text)
        if not cleaned:
            raise ValueError(f"文件没有可索引内容: {file_name}")

        return LoadedDocument(
            source_name=file_name,
            source_type=source_type,
            text=cleaned,
            metadata=metadata,
        )

    def _load_json(self, data: bytes) -> str:
        payload = json.loads(data.decode("utf-8", errors="ignore"))
        return json.dumps(payload, ensure_ascii=False, indent=2)

    def _load_csv(self, data: bytes, delimiter: str) -> str:
        text = data.decode("utf-8", errors="ignore")
        reader = csv.reader(io.StringIO(text), delimiter=delimiter)
        rows = ["\t".join(cell.strip() for cell in row) for row in reader]
        return "\n".join(row for row in rows if row.strip())

    def _load_pdf(self, data: bytes) -> str:
        reader = PdfReader(io.BytesIO(data))
        pages = []
        for page_index, page in enumerate(reader.pages, start=1):
            content = page.extract_text() or ""
            if content.strip():
                pages.append(f"[第 {page_index} 页]\n{content.strip()}")
        return "\n\n".join(pages)

    def _load_docx(self, data: bytes) -> str:
        document = DocxDocument(io.BytesIO(data))
        paragraphs = [paragraph.text.strip() for paragraph in document.paragraphs if paragraph.text.strip()]
        return "\n".join(paragraphs)

    def _load_xlsx(self, data: bytes) -> str:
        workbook = load_workbook(io.BytesIO(data), data_only=True, read_only=True)
        lines: list[str] = []
        for sheet in workbook.worksheets:
            lines.append(f"[工作表] {sheet.title}")
            for row in sheet.iter_rows(values_only=True):
                values = [str(cell).strip() for cell in row if cell is not None and str(cell).strip()]
                if values:
                    lines.append("\t".join(values))
            lines.append("")
        return "\n".join(lines)

    def _normalize_text(self, value: str) -> str:
        text = value.replace("\r\n", "\n").replace("\r", "\n")
        text = re.sub(r"\n{3,}", "\n\n", text)
        text = re.sub(r"[ \t]{2,}", " ", text)
        return text.strip()
