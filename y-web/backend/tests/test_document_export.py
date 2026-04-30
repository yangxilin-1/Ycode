from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.tools.write_document import WriteDocumentTool


def test_document_export_generates_docx_and_pdf_for_chinese_content() -> None:
    tool = WriteDocumentTool()
    html = """
    <h2>盛夏的诗意：色彩、蝉鸣与冰镇西瓜</h2>
    <p>当第一缕燥热的微风拂过树梢，夏天便已悄然而至。</p>
    <h3>繁茂的色彩与跳动的生命</h3>
    <p>夏天的底色是浓郁的绿，阳光穿过层层叠叠的枝叶，洒下细碎金光。</p>
    <ul>
      <li>色彩鲜明</li>
      <li>声音热烈</li>
    </ul>
    """

    docx_bytes = tool._html_to_docx("盛夏的诗意：色彩、蝉鸣与冰镇西瓜", html)
    pdf_bytes = tool._html_to_pdf("盛夏的诗意：色彩、蝉鸣与冰镇西瓜", html)

    assert docx_bytes[:2] == b"PK"
    assert pdf_bytes.startswith(b"%PDF")
    assert len(docx_bytes) > 1000
    assert len(pdf_bytes) > 1000
