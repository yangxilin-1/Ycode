"""
tool_intent_router — 宽松意图路由（LLM 优先决策版）

核心理念：**让 LLM 自己决定用哪些工具**。

路由器只做一件事：排除"明显不需要任何工具"的场景。
其余场景，将全部工具交给 LLM，由模型的 tool calling 能力自主判断。

路由模式：
- NONE   → 纯聊天/问候/改写/纯数学/纯代码，不传任何工具（零额外开销）
- ALL    → 其余所有场景，传全部工具，让 LLM 自主决策

为什么不做 SUBSET？
- 正则匹配覆盖不了自然语言的多样性（"杭州周末带小朋友去哪好" 不会命中"景点推荐"正则）
- 错误排除工具比多传几个工具的代价大得多
- 现代 LLM 原生 tool calling 已经足够智能，不需要我们替它选
- 通过优化 description 和 system prompt 引导 LLM，比正则精准得多

性能考量：
- 8 个工具定义约 ~600 tokens，对 128k context 模型几乎无影响
- 真正省 tokens 的是 NONE 模式（寒暄/闲聊直接跳过）
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from .patterns import (
    ACK_PATTERN,
    CODE_PATTERN,
    CONTEXT_FOLLOWUP_PREFIX,
    HAS_SEARCHABLE_ENTITY,
    IMAGE_NEED_PATTERN,
    MATH_KEYWORD_PATTERN,
    MATH_ONLY_PATTERN,
    PURE_FOLLOWUP_PATTERN,
    REALTIME_SIGNAL_PATTERN,
    RECENCY_WORD_CLEANUP_PATTERN,
    REWRITE_PATTERN,
    SEARCH_FOLLOWUP_VERB_PATTERN,
    SEARCH_QUERY_OUTPUT_CLAUSE_START_PATTERN,
    SEARCH_PHRASE_CLEANUPS,
    SEARCH_TIME_PREFIX_PATTERN,
    TOOL_SIGNAL_PATTERN,
    TRAVEL_PATTERN,
    URL_EXTRACT_PATTERN,
    WEATHER_CITY_PATTERN,
    WEATHER_CITY_SUFFIX_PATTERN,
    WEATHER_QUERY_PATTERN,
)

META_CHAT_PATTERN = re.compile(
    r"(你会什么|你能做什么|你有哪些功能|你可以帮我做什么|介绍一下你自己|你是谁|你叫什么)",
    re.IGNORECASE,
)
CREATIVE_TASK_PATTERN = re.compile(
    r"(写(?:一篇|一个|个)?|帮我想|想个|起个|取个|编一个|创作|写首|写一首|"
    r"文案|标题|slogan|广告语|故事|小说|诗|设定|角色设定|头脑风暴|脑暴)",
    re.IGNORECASE,
)
FORMAT_ONLY_PATTERN = re.compile(
    r"(润色|改写|翻译|总结|缩写|扩写|提炼|整理成|改成|转换成|转为|格式化)",
    re.IGNORECASE,
)
SUBJECTIVE_PREFERENCE_PATTERN = re.compile(
    r"(顺不顺口|更顺口|好不好听|好不好看|更自然|文风像不像|表达好不好|"
    r"哪个好听|哪个顺眼|审美|命名建议|哪个更顺|哪个更自然)",
    re.IGNORECASE,
)
DOCUMENT_FOLLOWUP_PATTERN = re.compile(
    r"(改成|改为|改下|修改|调整|润色|扩写|缩写|精简|详细一点|详细些|"
    r"重写|重生成|重新生成|重新写|再写一版|换成|换个主题|换一种|续写|继续写|"
    r"补充|补全|加上|增加|删掉|删除|保留|按照|围绕|变成)",
    re.IGNORECASE,
)
DOCUMENT_REFERENCE_PATTERN = re.compile(
    r"(这篇|这段|这版|这一版|这份|这个稿子|这稿子|这篇文章|这篇作文|这封信|"
    r"这份报告|这个文档|这份文档|上面那篇|刚才那篇|上一篇|上一版|刚才那个)",
    re.IGNORECASE,
)
DOCUMENT_CRAFT_PATTERN = re.compile(
    r"(文风|风格|语气|语感|口语|正式|活泼|简洁|详细|自然|文学|抒情|"
    r"议论文|记叙文|说明文|第一人称|第三人称|小学生|初中|高中|"
    r"标题|题目|开头|结尾|段落|结构|主题|主线|视角|篇幅|字数|提纲|中心思想)",
    re.IGNORECASE,
)
DOCUMENT_CREATE_PATTERN = re.compile(
    r"("
    r"(?:生成|创建|制作|导出|下载|写成|整理成|保存为|做成|产出|输出).{0,16}(?:word|docx|文档|报告|方案|计划书|总结|邮件|通知|公告|纪要|论文|作文)"
    r"|(?:word|docx).{0,16}(?:生成|创建|制作|导出|下载|写|保存)"
    r"|(?:写|起草|撰写|生成|整理).{0,16}(?:报告|方案|计划书|总结|文档|邮件|通知|公告|会议纪要|纪要|论文|作文)"
    r")",
    re.IGNORECASE,
)
NON_DOCUMENT_DOMAIN_PATTERN = re.compile(
    r"(按钮|页面|界面|弹窗|侧边栏|列表|颜色模式|深色模式|浅色模式|前端|后端|代码|"
    r"接口|数据库|搜索|天气|股价|新闻|网页|链接|网址|浏览器|定位|模型)",
    re.IGNORECASE,
)
QUESTION_SIGNAL_PATTERN = re.compile(r"[？?]|(怎么|为什么|为何|什么|谁|哪|哪里|哪儿|几时|多少|能不能|可不可以)")


def _is_context_followup(text: str) -> bool:
    """
    检测是否为上下文跟进问题 — 这类问题基于对话历史即可回答，不需要搜索。

    典型例子：
    - 问完天气 → "那我穿什么" "需要带伞吗"
    - 问完方案 → "那怎么办" "具体怎么做"
    - 问完推荐 → "哪个好" "选哪个"
    """
    t = text.strip()

    # 太长的不算跟进（可能包含独立话题）
    if len(t) > 15:
        return False

    # 纯跟进短语（不以"那"开头的通用跟进）
    if PURE_FOLLOWUP_PATTERN.fullmatch(t):
        return True

    # "那..."开头的短问题
    if CONTEXT_FOLLOWUP_PREFIX.match(t):
        # 但如果包含具体可搜索实体，不算纯跟进
        if HAS_SEARCHABLE_ENTITY.search(t):
            return False
        # 如果包含工具信号词（天气/新闻/URL等），需要搜索
        if TOOL_SIGNAL_PATTERN.search(t):
            return False
        return True

    return False


class ToolRouteMode(Enum):
    NONE = "none"
    ALL = "all"


@dataclass(slots=True)
class ToolPrefetchSpec:
    """高置信度工具预取指令 — 投机预取时使用。"""
    tool_name: str
    arguments: dict[str, Any]
    confidence: float = 0.9  # 0-1，越高越确定


@dataclass(slots=True)
class ToolRoutingResult:
    mode: ToolRouteMode
    tool_names: list[str] = field(default_factory=list)  # ALL 模式时为空，表示全部
    hints: list[str] = field(default_factory=list)
    reason: str = ""
    default_search: bool = False
    must_search: bool = False
    context_only: bool = False
    prefetch: list[ToolPrefetchSpec] = field(default_factory=list)  # 投机预取指令


def route_tools(user_input: str, **_kwargs) -> ToolRoutingResult:
    """
    宽松路由：只排除明显不需要工具的场景，其余交给 LLM。

    返回 NONE → 不传工具
    返回 ALL  → 传全部工具，让 LLM 自主决策

    高置信度场景会附带 prefetch 指令，供查询引擎投机预取。
    """
    text = str(user_input or "").strip()
    if not text:
        return ToolRoutingResult(mode=ToolRouteMode.NONE, reason="空输入")

    followup_search_topic = _resolve_followup_search_topic(_kwargs)
    if followup_search_topic:
        hints = _generate_soft_hints(text, followup_search_topic=followup_search_topic)
        prefetch = _generate_prefetch_specs(text, _kwargs)
        return ToolRoutingResult(
            mode=ToolRouteMode.ALL,
            hints=hints,
            default_search=True,
            must_search=True,
            prefetch=prefetch,
            reason="跟进搜索请求，沿用上一轮主题",
        )

    if _should_continue_document_workflow(text, _kwargs):
        hints = _generate_soft_hints(text, followup_search_topic=followup_search_topic)
        recent_document_title = str(_kwargs.get("recent_document_title") or "").strip()
        recent_document_type = str(_kwargs.get("recent_document_type") or "").strip()
        doc_label = f"《{recent_document_title}》" if recent_document_title else "上一轮文档"
        if recent_document_type:
            hints.append(f"{doc_label} 的文档类型是 {recent_document_type}。")
        hints.append(f"这轮是在继续修改 {doc_label}，优先继续调用 write_document 重新生成完整文档。")
        hints.append("不要只在聊天里口头说明改动思路；如果用户是在改稿、换主题、续写或补充，就直接产出新的完整文档。")
        return ToolRoutingResult(
            mode=ToolRouteMode.ALL,
            hints=hints,
            default_search=False,
            must_search=False,
            prefetch=[],
            reason="延续上一轮文档生成任务",
        )

    if _should_answer_from_context(text, _kwargs):
        return ToolRoutingResult(
            mode=ToolRouteMode.NONE,
            context_only=True,
            reason="基于现有对话上下文即可回答",
        )

    if DOCUMENT_CREATE_PATTERN.search(text):
        hints = _generate_soft_hints(text, followup_search_topic=followup_search_topic)
        hints.append("用户要求生成可下载 Word/docx/正式文档；必须调用 write_document，不能只在聊天里说明，也不要道歉。")
        hints.append("write_document 的 content 参数要写完整 HTML 正文，生成后再用简短文字告知已完成。")
        return ToolRoutingResult(
            mode=ToolRouteMode.ALL,
            hints=hints,
            default_search=False,
            must_search=False,
            prefetch=[],
            reason="明确的文档/Word 生成请求",
        )

    conversation_context = str(_kwargs.get("conversation_context") or "").strip()
    recent_assistant_content = str(_kwargs.get("recent_assistant_content") or "").strip()
    if _is_context_followup(text) and conversation_context and not recent_assistant_content:
        hints = _generate_soft_hints(text, followup_search_topic=followup_search_topic)
        prefetch = _generate_prefetch_specs(text, _kwargs)
        return ToolRoutingResult(
            mode=ToolRouteMode.ALL,
            hints=hints,
            default_search=True,
            prefetch=prefetch,
            reason="跟进问题需要结合上一轮主题搜索",
        )

    # ── 优先检查：如果包含工具信号词，一定不排除 ──
    if TOOL_SIGNAL_PATTERN.search(text):
        hints = _generate_soft_hints(text, followup_search_topic=followup_search_topic)
        prefetch = _generate_prefetch_specs(text, _kwargs)
        return ToolRoutingResult(
            mode=ToolRouteMode.ALL,
            hints=hints,
            default_search=True,
            must_search=_should_force_search(text),
            prefetch=prefetch,
            reason="包含工具相关信号词",
        )

    # ── 排除：明显不需要工具的场景 ──
    if _is_plain_chat(text):
        return ToolRoutingResult(mode=ToolRouteMode.NONE, reason="寒暄/确认")

    if _is_pure_rewrite(text):
        return ToolRoutingResult(mode=ToolRouteMode.NONE, reason="改写/翻译任务")

    if _is_pure_math(text):
        return ToolRoutingResult(mode=ToolRouteMode.NONE, reason="数学计算")

    if _is_pure_code(text):
        return ToolRoutingResult(mode=ToolRouteMode.NONE, reason="代码生成/调试")

    # ── 其余场景：默认把工具交给模型自主决策。QueryEngine 仍会保持普通回答真流式输出。 ──
    return ToolRoutingResult(
        mode=ToolRouteMode.ALL,
        hints=_generate_soft_hints(text, followup_search_topic=followup_search_topic),
        default_search=False,
        prefetch=[],
        reason="默认启用工具定义，由模型自主决定是否调用",
    )


def _should_answer_from_context(text: str, kwargs: dict[str, Any]) -> bool:
    """
    识别“基于上文就能答”的跟进问题。

    只有同时满足以下条件才免搜：
    - 当前输入是典型短跟进
    - 最近一轮 assistant 已经给出实质性内容
    - 当前句子没有新的可搜索实体 / URL / 明确搜索指令
    """
    if not _is_context_followup(text):
        return False
    if SEARCH_FOLLOWUP_VERB_PATTERN.search(text):
        return False
    if HAS_SEARCHABLE_ENTITY.search(text):
        return False
    if TOOL_SIGNAL_PATTERN.search(text):
        return False

    recent_assistant_content = str(kwargs.get("recent_assistant_content") or "").strip()
    return len(recent_assistant_content) >= 20


def _should_force_search(text: str) -> bool:
    """必须联网查证的高确定性场景。"""
    normalized = str(text or "").strip()
    if not normalized:
        return False
    return bool(
        WEATHER_QUERY_PATTERN.search(normalized)
        or URL_EXTRACT_PATTERN.search(normalized)
        or REALTIME_SIGNAL_PATTERN.search(normalized)
        or SEARCH_FOLLOWUP_VERB_PATTERN.search(normalized)
    )


def _should_continue_document_workflow(text: str, kwargs: dict[str, Any]) -> bool:
    recent_document_title = str(kwargs.get("recent_document_title") or "").strip()
    if not recent_document_title:
        return False

    normalized = str(text or "").strip()
    if not normalized:
        return False
    recent_user_context = str(kwargs.get("conversation_context") or "").strip()
    if URL_EXTRACT_PATTERN.search(normalized):
        return False
    if SEARCH_FOLLOWUP_VERB_PATTERN.search(normalized):
        return False
    if REALTIME_SIGNAL_PATTERN.search(normalized) or WEATHER_QUERY_PATTERN.search(normalized):
        return False
    if NON_DOCUMENT_DOMAIN_PATTERN.search(normalized):
        return False

    has_doc_reference = bool(DOCUMENT_REFERENCE_PATTERN.search(normalized))
    has_doc_craft_signal = bool(DOCUMENT_CRAFT_PATTERN.search(normalized))
    has_followup_edit_signal = bool(DOCUMENT_FOLLOWUP_PATTERN.search(normalized))
    looks_like_question = bool(QUESTION_SIGNAL_PATTERN.search(normalized))
    previous_turn_is_document_request = bool(
        re.search(r"(写|起草|撰写|生成|整理|创作).{0,18}(作文|文章|文档|报告|方案|总结|邮件|纪要|论文)", recent_user_context, re.IGNORECASE)
    )
    short_instruction = len(normalized) <= 28 and not looks_like_question

    if has_doc_reference and (has_followup_edit_signal or has_doc_craft_signal or short_instruction):
        return True

    if has_doc_craft_signal and short_instruction:
        return True

    if has_followup_edit_signal and (has_doc_reference or has_doc_craft_signal):
        return True

    if has_followup_edit_signal and previous_turn_is_document_request and short_instruction:
        return True

    if previous_turn_is_document_request and short_instruction and normalized.startswith(("按", "照", "换", "改", "重", "补", "续", "保留", "围绕", "以")):
        return True

    return (
        _is_context_followup(normalized)
        and (has_doc_reference or has_doc_craft_signal or previous_turn_is_document_request)
        and not HAS_SEARCHABLE_ENTITY.search(normalized)
        and not TOOL_SIGNAL_PATTERN.search(normalized)
    )


def _generate_soft_hints(text: str, *, followup_search_topic: str = "") -> list[str]:
    """
    生成软提示，帮助 LLM 更快聚焦（但不强制）。
    这些 hints 会注入 system prompt，作为温和建议。
    """
    hints: list[str] = []

    if followup_search_topic:
        hints.append(f"这是跟进搜索请求，搜索主题沿用上一轮问题：{followup_search_topic}")
        hints.append("优先先做一次精准 smart_search；如果首搜已有相关结果，直接回答，不要反复改写 query。")

    # 天气信号
    if re.search(r"(天气|气温|温度|下雨|下雪|预报|几度|冷不冷|热不热|带伞|forecast|weather)", text, re.IGNORECASE):
        hints.append("用户可能在问天气，优先考虑 weather_fetch。")

    # 实时信息信号
    if re.search(r"(最新|最近|新闻|热搜|实时|当前|现在.{0,4}(?:价格|多少钱|股价))", text, re.IGNORECASE):
        hints.append("用户可能需要实时信息，考虑 smart_search。")

    # 时效性/热门/流行/出名类问题
    if re.search(r"(出名|流行|热门|爆火|排行|排名|榜单)", text, re.IGNORECASE):
        hints.append("涉及热门/出名/流行话题，建议调用 smart_search 获取最新信息。")

    # 旅游/地点推荐信号（宽松匹配）
    if re.search(r"(好玩|景点|旅游|攻略|去哪|玩什么|逛哪|值得去|推荐.{0,4}地方|有什么.{0,6}(?:地方|景点))", text, re.IGNORECASE):
        hints.append("旅游/景点推荐类问题，考虑用 smart_search 一次拿网页结果和图片参考。")

    # 美食/餐厅推荐
    if re.search(r"(好吃|美食|餐厅|饭店|推荐.{0,4}(?:吃|餐|店)|哪里好吃)", text, re.IGNORECASE):
        hints.append("美食/餐厅推荐，考虑 smart_search 并开启图片参考。")

    # URL
    if re.search(r"https?://\S+", text, re.IGNORECASE):
        hints.append("用户提供了 URL，考虑 web_fetch 读取内容。")

    # 文档写作
    if DOCUMENT_CREATE_PATTERN.search(text):
        hints.append("用户需要生成正式文档或 Word/docx 文件，优先调用 write_document。")

    # 图片需求
    if re.search(r"(找|搜|看看|给我|展示).{0,6}(图片|照片|图)|长什么样|什么样子", text, re.IGNORECASE):
        hints.append("用户需要视觉参考，考虑 smart_search 并开启图片参考。")

    # 可视化
    if re.search(r"(画|做|生成|展示).{0,6}(图表|柱状图|饼图|折线图|表格)|可视化|数据对比|做个表", text, re.IGNORECASE):
        hints.append("用户需要数据可视化，考虑 show_widget。")

    # 文件创建
    if re.search(r"(生成|导出|下载|创建).{0,6}(文件|表格|excel|csv|json|代码)", text, re.IGNORECASE):
        hints.append("用户需要生成文件，考虑 create_file。")

    return hints


def _is_plain_chat(text: str) -> bool:
    """简短的寒暄/确认/感谢。"""
    return bool(ACK_PATTERN.fullmatch(text))


def _is_pure_rewrite(text: str) -> bool:
    """以改写/翻译动词开头且没有工具信号。"""
    return bool(REWRITE_PATTERN.search(text))


def _is_pure_math(text: str) -> bool:
    """纯数学表达式或数学计算请求。"""
    return bool(MATH_ONLY_PATTERN.fullmatch(text) or MATH_KEYWORD_PATTERN.search(text))


def _is_pure_code(text: str) -> bool:
    """明确的代码生成/调试请求。"""
    return bool(CODE_PATTERN.search(text))


# ── 投机预取参数构造 ──


def _generate_prefetch_specs(text: str, kwargs: dict) -> list[ToolPrefetchSpec]:
    """
    仅为高确定性搜索场景生成工具预取指令。

    核心策略：**默认允许搜索，但只对高置信度场景预取**。
    - 明确信号场景：优先预取 weather_fetch / web_fetch / smart_search
    - 一般事实问题：交给 LLM 在 tool calling 阶段决定，不默认阻塞式预取
    - 纯创作 / 改写 / 代码 / 数学 / 格式整理 / 主观判断 / 助手自我介绍等场景：不预取搜索
    """
    specs: list[ToolPrefetchSpec] = []
    followup_search_topic = _resolve_followup_search_topic(kwargs)

    if followup_search_topic:
        search_query = _build_prefetch_search_query(followup_search_topic)
        if search_query and len(search_query) >= 2:
            specs.append(ToolPrefetchSpec(
                tool_name="smart_search",
                arguments={"query": search_query},
                confidence=0.98,
            ))
        return _dedupe_prefetch_specs(specs)

    # ── ★ 上下文跟进：用对话上下文丰富搜索词 ★ ──
    # "那我穿什么" 不该搜"穿什么"，而应搜"西安 14度 穿什么"
    conversation_context = str(kwargs.get("conversation_context") or "").strip()
    if _is_context_followup(text) and conversation_context:
        enriched_query = _enrich_query_with_context(text, conversation_context)
        if enriched_query and len(enriched_query) >= 4:
            specs.append(ToolPrefetchSpec(
                tool_name="smart_search",
                arguments={"query": enriched_query},
                confidence=0.85,
            ))
            return _dedupe_prefetch_specs(specs)

    # ── 天气预取 ──
    if WEATHER_QUERY_PATTERN.search(text):
        city = _extract_weather_city(text, kwargs)
        if city:
            specs.append(ToolPrefetchSpec(
                tool_name="weather_fetch",
                arguments={"query": text},
                confidence=0.95,
            ))

    # ── URL 预取 ──
    url_match = URL_EXTRACT_PATTERN.search(text)
    if url_match:
        specs.append(ToolPrefetchSpec(
            tool_name="web_fetch",
            arguments={"url": url_match.group(1)},
            confidence=0.95,
        ))

    # ── 搜索预取（实时信息/热门/新闻类）——高置信度 ──
    if REALTIME_SIGNAL_PATTERN.search(text) and not url_match:
        search_query = _build_prefetch_search_query(text)
        if search_query and len(search_query) >= 4:
            specs.append(ToolPrefetchSpec(
                tool_name="smart_search",
                arguments={"query": search_query},
                confidence=0.92,
            ))

    # ── 图文/推荐类搜索预取（含图片，系统自动配图） ──
    if IMAGE_NEED_PATTERN.search(text) or TRAVEL_PATTERN.search(text):
        search_query = _build_prefetch_search_query(text)
        if search_query and len(search_query) >= 2:
            specs.append(ToolPrefetchSpec(
                tool_name="smart_search",
                arguments={"query": search_query, "include_images": True},
                confidence=0.9,
            ))

    return _dedupe_prefetch_specs(specs)


def _extract_weather_city(text: str, kwargs: dict) -> str:
    """从用户输入或 client_context 中提取天气查询的城市。"""
    # 先从用户文本中提取
    match = WEATHER_CITY_PATTERN.search(text)
    if match:
        city = match.group(1).strip()
        if len(city) >= 2 and not WEATHER_QUERY_PATTERN.fullmatch(city):
            return city

    match = WEATHER_CITY_SUFFIX_PATTERN.search(text)
    if match:
        city = match.group(1).strip()
        if len(city) >= 2 and not WEATHER_QUERY_PATTERN.fullmatch(city):
            return city

    # 从 client_context 中获取
    client_context = kwargs.get("client_context") or {}
    if isinstance(client_context, dict):
        current_city = str(client_context.get("current_city") or "").strip()
        if current_city:
            return current_city
        # 有坐标也可以传给天气工具
        lat = str(client_context.get("latitude") or "").strip()
        lon = str(client_context.get("longitude") or "").strip()
        if lat and lon:
            return f"{lat},{lon}"

    return ""


def _build_prefetch_search_query(text: str) -> str:
    """构造搜索预取的查询词 — 直接用用户输入，去掉冗余词。"""
    query = text.strip()
    output_clause_match = SEARCH_QUERY_OUTPUT_CLAUSE_START_PATTERN.search(query)
    if output_clause_match and output_clause_match.start() > 0:
        query = query[:output_clause_match.start()].strip()

    preserve_recency_terms = bool(REALTIME_SIGNAL_PATTERN.search(text) or SEARCH_TIME_PREFIX_PATTERN.search(text))
    if not preserve_recency_terms:
        query = SEARCH_TIME_PREFIX_PATTERN.sub("", query)
    for pattern, repl in SEARCH_PHRASE_CLEANUPS:
        if preserve_recency_terms and pattern == RECENCY_WORD_CLEANUP_PATTERN:
            continue
        query = re.sub(pattern, repl, query, flags=re.IGNORECASE)

    query = re.sub(r'["\'（）()\[\]【】]', " ", query)
    query = re.sub(r"[，。！？、,.!?:：;；/\\]+", " ", query)
    query = re.sub(r"\s+", " ", query).strip()

    game_mode_match = re.search(
        r"(?P<subject>[\u4e00-\u9fffA-Za-z0-9]+?)\s+(?P<feature>[\u4e00-\u9fffA-Za-z0-9]+?(?:模式|玩法|活动|功能))$",
        query,
    )
    if game_mode_match:
        subject = game_mode_match.group("subject").strip()
        feature = game_mode_match.group("feature").strip()
        return f"{subject} {feature}".strip()

    return query.strip()


def _enrich_query_with_context(text: str, conversation_context: str) -> str:
    """用对话上下文丰富跟进问题的搜索词。

    例如：
      上下文: "西安天气怎么样"  +  跟进: "那我穿什么"
      → 搜索词: "西安天气 穿什么"

      上下文: "杭州有什么好玩的"  +  跟进: "那怎么去"
      → 搜索词: "杭州好玩 怎么去"
    """
    # 上下文用完整清洗提取关键词
    context_keywords = _build_prefetch_search_query(conversation_context)

    # 跟进问题只清理引导词，保留问句结构（"穿什么"比"穿"更有搜索价值）
    followup = text.strip()
    followup = re.sub(
        r"^(?:那|那我|那你|那就|那要|那该|那么|那这|然后|所以|这样的话|那接下来)\s*",
        "", followup,
    )
    followup = re.sub(r"[？?。！!…]+$", "", followup).strip()

    if not context_keywords and not followup:
        return text.strip()
    if not context_keywords:
        return followup
    if not followup:
        return context_keywords

    # 合并：上下文关键词 + 跟进问题
    combined = f"{context_keywords} {followup}"
    return re.sub(r"\s+", " ", combined).strip()


def _dedupe_prefetch_specs(specs: list[ToolPrefetchSpec]) -> list[ToolPrefetchSpec]:
    if not specs:
        return []

    deduped: list[ToolPrefetchSpec] = []
    smart_search_with_images: ToolPrefetchSpec | None = None
    seen_signatures: set[tuple[str, tuple[tuple[str, str], ...]]] = set()

    for spec in specs:
        if spec.tool_name == "smart_search" and bool(spec.arguments.get("include_images")):
            if smart_search_with_images is None or spec.confidence >= smart_search_with_images.confidence:
                smart_search_with_images = spec
            continue

        signature = (
            spec.tool_name,
            tuple(sorted((str(k), str(v)) for k, v in (spec.arguments or {}).items())),
        )
        if signature in seen_signatures:
            continue
        seen_signatures.add(signature)
        deduped.append(spec)

    if smart_search_with_images is not None:
        deduped = [spec for spec in deduped if spec.tool_name != "smart_search"]
        deduped.append(smart_search_with_images)

    return deduped


def _resolve_followup_search_topic(kwargs: dict[str, Any]) -> str:
    topic = str(kwargs.get("followup_search_topic") or "").strip()
    text = str(kwargs.get("search_followup_input") or "").strip()
    if topic and _is_generic_search_followup(text):
        return topic
    return ""


def _is_generic_search_followup(text: str) -> bool:
    normalized = str(text or "").strip()
    if not normalized or not SEARCH_FOLLOWUP_VERB_PATTERN.search(normalized):
        return False

    compact = re.sub(r"[\s，。！？、,.!?:：;；/\\]+", "", normalized)
    compact = re.sub(r"^(?:请你|请|你帮我|帮我|麻烦你|给我|替我|你|再帮我|再|继续|顺便|去|先|可以|能不能)+", "", compact)
    compact = re.sub(r"(?:搜(?:索)?|查(?:询)?|检索)", "", compact, count=1)
    compact = re.sub(r"(?:一下|下|一搜|一查|吧|呢|呀|啊|哈|嘛|呗|啦|哦)+$", "", compact)
    compact = re.sub(r"^(?:这个|这事|这个事|这件事|这个问题|这个话题|那个|那个事)$", "", compact)
    compact = re.sub(r"(?:这个|这事|这个事|这件事|这个问题|这个话题|那个|那个事)$", "", compact)
    return not compact
