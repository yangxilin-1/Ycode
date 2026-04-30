"""
patterns — 全局正则表达式 & 常量集中管理

所有正则模式统一在此定义，消除 query_engine / tool_intent_router 之间的重复。
按功能分区，便于维护和测试。
"""
from __future__ import annotations

import re

# =============================================================================
# 常量
# =============================================================================

MAX_TOOL_ITERATIONS = 15
MAX_WEB_SEARCH_CALLS_PER_TURN = 2
MAX_HISTORY_MESSAGES = 20
CONTEXT_COMPRESS_THRESHOLD = 14
DEFAULT_TOOL_TIMEOUT = 60

TOOL_TIMEOUTS: dict[str, int] = {
    "weather_fetch": 20,
    "smart_search": 35,
    "web_fetch": 45,
    "knowledge_search": 15,
    "create_file": 30,
    "write_document": 60,
    "show_widget": 15,
}

PARALLEL_SAFE_TOOL_NAMES = frozenset({
    "smart_search", "web_fetch", "knowledge_search", "weather_fetch",
})

# 投机预取配置
PREFETCH_CONFIDENCE_THRESHOLD = 0.80
PREFETCH_INJECT_TOOLS = frozenset({"weather_fetch", "smart_search", "web_fetch"})

SEARCH_QUERY_STOPWORDS = frozenset({
    "帮我", "搜索", "搜", "搜一下", "查", "查一下", "查询", "检索", "一下", "一下子",
    "请", "请帮我", "麻烦你", "你", "你帮我", "给我", "替我", "再", "继续", "顺便", "去", "先",
    "我想知道", "我想了解", "告诉我", "知道", "你知道", "了解", "你了解", "吗", "呢", "呀",
    "啊", "吧", "嘛", "现在", "当前", "最近", "近日", "今天", "今年", "本周", "这周", "本月",
    "热门", "推荐", "截图",
})

# =============================================================================
# 问候 / 身份
# =============================================================================

GREETING_PATTERN = re.compile(
    r"^[\s，。！？、,.!?\s]*(?:你好|您好|嗨|hi|hello|哈喽|嘿|hey|早上好|下午好|晚上好|早安|晚安)[\s，。！？、,.!?\s]*$",
    re.IGNORECASE,
)
IDENTITY_PATTERN = re.compile(
    r"^[\s，。！？、,.!?\s]*(?:你是谁|你叫什么|你是什么|你是哪个|你是啥|介绍一下你自己|你的名字|who are you)[\s，。！？、,.!?\s]*$",
    re.IGNORECASE,
)

# =============================================================================
# 天气
# =============================================================================

WEATHER_QUERY_PATTERN = re.compile(
    r"(天气|气温|温度|下雨|下雪|降雨|降雪|晴天?|阴天?|多云|雷雨|风力|湿度|预报|几度|多少度|冷不冷|热不热|"
    r"带伞|weather|forecast|temperature|rain|snow|sunny|cloudy|windy)",
    re.IGNORECASE,
)
WEATHER_TIME_WORD_PATTERN = re.compile(
    r"(今天|明天|后天|今晚|现在|当前|此刻|最近|本周|这周|周末|未来|接下来|未来几天|"
    r"today|tomorrow|tonight|now|current|this week|weekend|next few days)",
    re.IGNORECASE,
)
WEATHER_HELPER_WORD_PATTERN = re.compile(
    r"(怎样|怎么样|如何|多少度|几度|冷不冷|热不热|带伞吗|要带伞吗|会不会|有没有|请问|帮我查(?:一下)?|"
    r"查(?:一下)?|看(?:一下)?|告诉我|给我看看|适合出门吗|适合穿什么)",
    re.IGNORECASE,
)
WEATHER_LOCAL_WORD_PATTERN = re.compile(
    r"(我这里|我们这里|这里|这边|当地|本地|当前城市|所在城市|当前位置|附近|周围|离我近的地方|"
    r"here|local|my city|current city)",
    re.IGNORECASE,
)
WEATHER_PUNCT_PATTERN = re.compile(r"[，。！？、,.!?/\\:;\"'()\[\]{}<>~`@#$%^&*_+=|-]+")

# =============================================================================
# 搜索 / 跟进
# =============================================================================

SEARCH_FOLLOWUP_VERB_PATTERN = re.compile(r"(搜(?:索)?|查(?:询)?|检索)", re.IGNORECASE)
SEARCH_QUERY_TOKEN_PATTERN = re.compile(r"[a-z]+\d*|\d+[a-z]*|[\u4e00-\u9fff]{1,}", re.IGNORECASE)
SEARCH_QUERY_DATE_PATTERN = re.compile(
    r"\b(?:20\d{2}|19\d{2})\b|(?:\d{1,2}月(?:\d{1,2}[日号])?)|(?:\d{1,2}[日号])|"
    r"(?:今天|昨日|昨天|明天|后天|本周|这周|本月|今年|明年|近日|最近|当前|现在)",
    re.IGNORECASE,
)

# =============================================================================
# 推荐 / 视觉
# =============================================================================

EXPLICIT_LINK_REQUEST_PATTERN = re.compile(
    r"(来源|出处|链接|地址|网址|url|原图|原地址|下载链接|source|link)",
    re.IGNORECASE,
)
VISUAL_RECOMMENDATION_QUERY_PATTERN = re.compile(
    r"(有什么.{0,8}(?:好玩|可玩)|有哪些.{0,8}(?:好玩|可玩)|哪里好玩|哪儿好玩|值得去(?:的)?(?:地方|景点)?|"
    r"景点推荐|旅游攻略|去哪玩|玩什么|有什么.{0,8}(?:地方|景点)|适合逛的地方|城市推荐|周边推荐|推荐.{0,8}(?:地方|景点)|"
    r"有什么.{0,8}(?:好吃|美食|小吃)|有哪些.{0,8}(?:好吃|美食|小吃)|哪里好吃|什么好吃|"
    r"美食推荐|餐厅推荐|小吃推荐|吃什么|去哪吃|必吃|特色美食|"
    r"推荐.{0,6}(?:手机|电脑|耳机|相机|手表|平板|键盘|显示器|鼠标|车|书|电影|游戏|APP|软件)|"
    r"(?:手机|电脑|耳机|相机|手表|平板)推荐|买哪个|哪个好|怎么选|选购|必买|"
    r"怎么搭配|穿搭推荐|装修风格|设计风格|穿什么好看|"
    r"有什么.{0,8}推荐|推荐几个|推荐一些|盘点|排行榜|必去|必看|"
    r"值得.{0,4}(?:买|看|去|吃|试|逛))",
    re.IGNORECASE,
)
IMAGE_REFERENCE_QUERY_PATTERN = re.compile(
    r"(图片|照片|配图|图文|截图|长什么样|什么样子|长啥样|啥样的|看图|看看图|想看图)",
    re.IGNORECASE,
)
RECOMMENDATION_HELPER_PATTERN = re.compile(
    r"(有什么.{0,8}(?:好玩|可玩|好吃|美食|推荐)|有哪些.{0,8}(?:好玩|可玩|好吃|美食|推荐)|"
    r"哪里好玩|哪儿好玩|哪里好吃|景点推荐|旅游攻略|美食推荐|餐厅推荐|小吃推荐|"
    r"去哪玩|玩什么|吃什么|去哪吃|买哪个|哪个好|怎么选|选购|"
    r"有什么.{0,8}(?:地方|景点)|适合逛的地方|城市推荐|周边推荐|推荐.{0,8}(?:地方|景点)|"
    r"推荐.{0,6}(?:手机|电脑|耳机|相机|手表|平板|键盘|显示器|鼠标|车|书|电影|游戏|APP|软件)|"
    r"怎么搭配|穿搭推荐|装修风格|设计风格|"
    r"推荐几个|推荐一些|盘点|排行榜|必去|必吃|必买|必看|"
    r"类似|之类|那种|这种|帮我推荐(?:一下)?|给我推荐(?:一下)?)",
    re.IGNORECASE,
)
VISUAL_QUERY_HELPER_PATTERN = re.compile(
    r"(图片|照片|配图|图文|截图|长什么样|什么样子|长啥样|啥样的|看图|看看图|想看图|给我找(?:几张)?图)",
    re.IGNORECASE,
)

# =============================================================================
# 内容清洗（Markdown / Think / Image 元数据）
# =============================================================================

MARKDOWN_IMAGE_ONLY_LINE_PATTERNS = (
    re.compile(r"^[ \t>]*(?:[-*+]|\d+\.)?\\s*!\[[^\]]*]\([^)]+\)\s*$", re.MULTILINE),
    re.compile(r"^[ \t>*-]*Embed:\s*!\[[^\]]*]\([^)]+\)\s*$", re.MULTILINE),
)
THINK_BLOCK_PATTERN = re.compile(r"<think>\s*.*?\s*</think>", re.IGNORECASE | re.DOTALL)
THINK_TAG_PATTERN = re.compile(r"</?think>", re.IGNORECASE)
GEMMA_THINK_BLOCK_PATTERN = re.compile(
    r"<\|channel\|?>\s*thought(?:\r?\n)?\s*.*?\s*(?:<channel\|>|<\|channel\|>)",
    re.IGNORECASE | re.DOTALL,
)
GEMMA_THINK_TAG_PATTERN = re.compile(
    r"<\|channel\|?>\s*thought|<channel\|>|<\|channel\|>",
    re.IGNORECASE,
)
MARKDOWN_IMAGE_INLINE_PATTERN = re.compile(r"!\[[^\]]*]\([^)]+\)")
MARKDOWN_TABLE_BLOCK_PATTERN = re.compile(
    r"(?:^|\n)\|[^\n]*\|\s*\n\|(?:\s*:?-{3,}:?\s*\|)+\s*\n(?:\|[^\n]*\|\s*\n?)*",
    re.MULTILINE,
)
IMAGE_METADATA_LINE_PATTERNS = (
    re.compile(r"(?im)^[ \t>*-]*(?:来源|source)\s*[:：]\s*https?://\S+\s*$"),
    re.compile(r"(?im)^[ \t>*-]*(?:图片|image)\s*[:：]\s*https?://\S+\s*$"),
    re.compile(r"(?im)^[ \t>*-]*(?:缩略图|thumbnail)\s*[:：]\s*https?://\S+\s*$"),
)
NUMBERED_LIST_ITEM_PATTERN = re.compile(r"(?m)^\s*(\d+)[\.)\、]\s*(.+?)\s*$")

# =============================================================================
# 路由排除（寒暄 / 改写 / 数学 / 代码）—— tool_intent_router 使用
# =============================================================================

ACK_PATTERN = re.compile(
    r"^\s*(你好|hi|hello|hey|嗨|哈喽|早上好|晚上好|早安|晚安|在吗|嘿|"
    r"谢谢|感谢|好的|好哦|明白了|知道了|收到|了解|OK|ok|嗯|对|没问题|行)[！!？?。.…\s]*$",
    re.IGNORECASE,
)
REWRITE_PATTERN = re.compile(
    r"^.{0,10}(润色|改写|换一种说法|翻译|缩写|扩写|改成|重写|优化一下|简化一下|"
    r"用(中文|英文|日文|韩文)(重新)?写|翻成|译成|转写)",
    re.IGNORECASE,
)
MATH_ONLY_PATTERN = re.compile(r"^\s*[\d\s\+\-\*\/\(\)\.%^]+(?:[=＝?？].*)?$")
MATH_KEYWORD_PATTERN = re.compile(
    r"^.{0,8}(计算|算一下|算出|求解|方程|积分|导数|微分|极限|概率)\b",
    re.IGNORECASE,
)
CODE_PATTERN = re.compile(
    r"(写一个|写个|实现|生成|开发|搭建|创建|做一个|做个|设计一个|设计个)"
    r".{0,15}"
    r"(代码|函数|类|脚本|程序|组件|接口|API|页面|网页|网站|应用|模板|表单"
    r"|模块|插件|工具|爬虫|游戏|动画|效果|样式|布局|服务|路由|配置|算法|hook|middleware)"
    r"|(?:代码|函数|类|bug|报错|异常|error|traceback).{0,20}(?:怎么|如何|为什么|修复|调试|优化)"
    r"|(?:用|使用|基于)\s*(?:vue|react|angular|next|nuxt|svelte|html|css|tailwind|bootstrap"
    r"|python|java|javascript|typescript|golang|go|rust|c\+\+|swift|kotlin|flutter|dart"
    r"|django|flask|fastapi|spring|express|nest|electron|node|php|laravel|ruby|rails"
    r"|jquery|webpack|vite|rollup|mysql|redis|docker|nginx|pytorch|tensorflow)"
    r"|(?:vue|react|angular|next|nuxt|svelte|html|css|tailwind|bootstrap"
    r"|python|java|javascript|typescript|golang|go|rust|c\+\+|swift|kotlin|flutter|dart"
    r"|django|flask|fastapi|spring|express|nest|electron|node|php|laravel|ruby|rails"
    r"|jquery|webpack|vite|rollup|mysql|redis|docker|nginx|pytorch|tensorflow)"
    r"\d*\s*.{0,10}(?:写|实现|开发|搭建|创建|做|设计|生成|部署|配置)",
    re.IGNORECASE,
)
TOOL_SIGNAL_PATTERN = re.compile(
    r"(天气|气温|温度|下雨|下雪|预报|几度|冷不冷|热不热|带伞"
    r"|最新|最近|新闻|热搜|现在.{0,4}(?:价格|多少钱|股价|汇率)|实时|当前.{0,4}(?:行情|市场)"
    r"|(?:今日|今天|本日|当日).{0,4}(?:价格|金价|银价|油价|汇率|行情|走势|股价)"
    r"|好玩|景点|旅游|攻略|推荐.{0,4}(?:餐厅|酒店|美食|好吃)"
    r"|知识库|内部文档|公司制度|产品文档"
    r"|帮我写.{0,8}(?:报告|方案|文档|总结|邮件)"
    r"|画.{0,4}(?:图|表|柱状图|饼图|折线图)|可视化|做个表|列个表"
    r"|找.{0,4}(?:图片|照片|截图)|长什么样|什么样子|截图"
    r"|生成.{0,4}(?:文件|表格)|导出|下载.{0,4}(?:文件|数据)"
    r"|出名|流行|热门|爆火|爆款|排行|排名|榜单"
    r"|https?://)",
    re.IGNORECASE,
)

# =============================================================================
# 上下文跟进检测 —— tool_intent_router 使用
# =============================================================================

CONTEXT_FOLLOWUP_PREFIX = re.compile(
    r"^(?:那|那我|那你|那就|那要|那该|那么|那这|然后|所以|这样的话|那接下来|那如果)",
)
PURE_FOLLOWUP_PATTERN = re.compile(
    r"^(?:怎么办|怎么做|怎么弄|为什么|为啥|什么意思|啥意思|"
    r"能详细说|具体说说|展开说说?|详细说说?|说说|讲讲|"
    r"然后呢|接着呢|还有呢|其他呢|别的呢|好的|继续|"
    r"可以吗|行吗|好吗|对吗|是吗|真的吗)"
    r"[？?。.！!…\s]*$",
    re.IGNORECASE,
)
HAS_SEARCHABLE_ENTITY = re.compile(
    r"[\u4e00-\u9fff]{2,}(?:市|省|区|县|镇|国|洲)"
    r"|[A-Z][a-zA-Z]{2,}"
    r"|https?://"
    r"|[\u4e00-\u9fff]{2,}(?:公司|集团|品牌|产品|软件|游戏|电影|电视剧)",
    re.IGNORECASE,
)

# =============================================================================
# 投机预取 —— tool_intent_router 使用
# =============================================================================

URL_EXTRACT_PATTERN = re.compile(r"(https?://\S+)")
WEATHER_CITY_PATTERN = re.compile(
    r"([\u4e00-\u9fff]{2,6}?)(?:市|区|县|镇|的)?(?:天气|气温|温度|下雨|下雪|预报|几度|多少度|冷不冷|热不热|带伞)",
    re.IGNORECASE,
)
WEATHER_CITY_SUFFIX_PATTERN = re.compile(
    r"(?:天气|气温|温度|下雨|下雪|预报|几度|多少度|冷不冷|热不热|带伞)(?:.*?)([\u4e00-\u9fff]{2,6}?)(?:市|区|县|镇)?[？?。！!，,\s]*$",
    re.IGNORECASE,
)
REALTIME_SIGNAL_PATTERN = re.compile(
    r"(最新|最近|新闻|热搜|现在.{0,4}(?:价格|多少钱|股价|汇率)|实时|当前.{0,4}(?:行情|市场)"
    r"|(?:今日|今天|本日|当日).{0,4}(?:价格|金价|银价|油价|汇率|行情|走势|股价)"
    r"|出名|流行|热门|爆火|爆款|排行|排名|榜单)",
    re.IGNORECASE,
)
IMAGE_NEED_PATTERN = re.compile(
    r"(找|搜|看看|给我|展示).{0,6}(图片|照片|图|截图)|长什么样|什么样子|截图",
    re.IGNORECASE,
)
TRAVEL_PATTERN = re.compile(
    r"(好玩|景点|旅游|攻略|去哪|玩什么|逛哪|值得去|推荐.{0,4}地方|有什么.{0,6}(?:地方|景点))",
    re.IGNORECASE,
)
SEARCH_TIME_PREFIX_PATTERN = re.compile(
    r"^(?:最近|近期|这两天|这几天|这阵子|刚刚|刚|目前|现在|当前)\s*",
    re.IGNORECASE,
)
RECENCY_WORD_CLEANUP_PATTERN = r"(?:最近|近期|这两天|这几天|这阵子|刚刚|刚|目前|现在|当前)"
SEARCH_QUERY_OUTPUT_CLAUSE_START_PATTERN = re.compile(
    r"(?:[，,。；;]?\s*(?:并且|并|然后|再|顺便|最后)?\s*(?:帮我|把|将)?\s*"
    r"(?:生成|制作|输出|导出|保存|写成|改成|做成|整理成|可视化|画|展示|排版|格式化)"
    r"(?:\s*(?:一份|一个|一篇|一张|一套))?\s*(?:正式的?|清晰的?|结构化的?)?\s*"
    r"(?:word|docx|pdf|excel|csv|ppt|pptx|markdown|md|json|html|网页|文档|文件|"
    r"报告|总结|纪要|方案|图表|柱状图|折线图|饼图|表格))",
    re.IGNORECASE,
)
SEARCH_PHRASE_CLEANUPS: list[tuple[str, str]] = [
    (r"^(?:你知道|你了解|知道|了解|帮我|请|请帮我|我想知道|我想了解|告诉我|你帮我|麻烦你|查一下|搜一下|搜索一下)\s*", ""),
    (r"^(?:给我看看|让我看看|给我看下|看下|看看|展示一下|展示下|展示)\s*", ""),
    (r"^(?:是不是|是否|有没有|有吗|听说|我听说|好像)\s*", ""),
    (r"^(?:帮我|请帮我|麻烦你|你帮我)?(?:简单|简要|详细|系统地)?(?:总结|汇总|整理|梳理|概括|盘点|分析|介绍|说明|列举|搜集)(?:一下)?\s*", ""),
    (RECENCY_WORD_CLEANUP_PATTERN, " "),
    (r"(?:出了一个|出了个|出了|上线了一个|上线了个|上线了|新增了一个|新增了个|新增了|有一个|有个)", " "),
    (r"(?:的)?(?:图片|照片|配图|图文|截图)$", ""),
    (r"(模式|玩法|活动|功能)(?:吗|么|没|没有)?$", r"\1"),
    (r"(?:是什么|是啥|吗|么|呢|呀|啊|吧|嘛)$", ""),
]
