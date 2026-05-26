/**
 * WelcomeScreen — 高级 Agent 欢迎页
 */
import { useState, useEffect } from "react";
import { Search, FileText, BarChart3 } from "lucide-react"; // 引入一些图标做提示词

export default function WelcomeScreen({ onSendMessage }) {
  const [greeting, setGreeting] = useState("");

  useEffect(() => {
    const hour = new Date().getHours();
    if (hour < 6) setGreeting("夜深了，");
    else if (hour < 9) setGreeting("早上好，");
    else if (hour < 12) setGreeting("上午好，");
    else if (hour < 14) setGreeting("中午好，");
    else if (hour < 18) setGreeting("下午好，");
    else if (hour < 23) setGreeting("晚上好，");
    else setGreeting("夜深了，");
  }, []);

  // 预设的提示词
  const suggestions = [
    { icon: <FileText size={16} />, text: "写一份工作报告word文档" },
    { icon: <BarChart3 size={16} />, text: "今日金价趋势" },
    { icon: <Search size={16} />, text: "解释量子计算的原理" },
  ];

  return (
    <div className="welcome-screen" style={{
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      padding: "20px 24px",
      animation: "fade-in-scale 0.8s cubic-bezier(0.16, 1, 0.3, 1)",
      width: "100%",
      marginTop: "-6vh", // 微微偏上，平衡下方输入框
    }}>
      
      {/* 高级感背景光晕 */}
      <div style={{
        position: "absolute",
        top: "40%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        width: "70vw",
        height: "70vw",
        maxWidth: "900px",
        maxHeight: "900px",
        background: "radial-gradient(circle, rgba(99, 102, 241, 0.05) 0%, transparent 60%)",
        pointerEvents: "none",
        zIndex: 0,
      }} />

      {/* 核心展示区 - 垂直居中排版，现代高级风 */}
      <div style={{ 
        textAlign: "center", 
        display: "flex", 
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        position: "relative", 
        zIndex: 1, 
        width: "100%",
        marginBottom: "40px" // 增加和下方输入框的间距
      }}>
        
        {/* 现代感文字排版 */}
        <div style={{ animation: "slide-up 0.9s cubic-bezier(0.16, 1, 0.3, 1)", display: "flex", flexDirection: "column", alignItems: "center", gap: "24px" }}>
          
          <h1 style={{
            fontSize: "clamp(24px, 3.5vw, 36px)", // 整体缩小字号，变得更加精致内敛
            letterSpacing: "-0.01em", 
            lineHeight: 1.3,
            margin: 0,
            fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif", 
            display: "flex",
            flexDirection: "column", 
            alignItems: "center",
            justifyContent: "center",
            gap: "4px" // 字号缩小后，间距也稍微收紧一点
          }}>
            {/* 问候语 */}
            <span style={{ 
              fontWeight: 500,
              color: "#4f46e5",
              fontSize: "0.85em", // 稍微调整比例，避免相对主标题显得过小
              letterSpacing: "0.02em"
            }}>
              {greeting || "你好，"}
            </span>
            {/* 主标题 */}
            <span style={{ 
              fontWeight: 600,
              color: "#0f172a"
            }}>
              今天有什么我可以帮你的？
            </span>
          </h1>

          {/* 优雅的提示词布局 */}
          <div className="welcome-suggestions" style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: "14px", // 增加间距
            marginTop: "16px" // 距离标题更远一点
          }}>
            {suggestions.map((item, i) => (
              <div 
                key={i}
                className="welcome-suggestion"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "10px 20px", // 气泡稍微做大一点点
                  background: "#ffffff", // 改用纯白底色
                  border: "1px solid rgba(226, 232, 240, 1)", // 边框稍微清晰一点
                  borderRadius: "16px", // 更圆润的角
                  fontSize: "14px",
                  color: "#475569", // 文字颜色加深
                  cursor: "pointer",
                  transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
                  boxShadow: "0 2px 8px rgba(15, 23, 42, 0.02)" // 增加极淡的阴影
                }}
                onMouseOver={(e) => {
                  e.currentTarget.style.borderColor = "#818cf8"; // Hover 时边框变蓝紫
                  e.currentTarget.style.color = "#4f46e5";
                  e.currentTarget.style.transform = "translateY(-1px)";
                  e.currentTarget.style.boxShadow = "0 4px 12px rgba(99, 102, 241, 0.08)";
                }}
                onMouseOut={(e) => {
                  e.currentTarget.style.borderColor = "rgba(226, 232, 240, 1)";
                  e.currentTarget.style.color = "#475569";
                  e.currentTarget.style.transform = "translateY(0)";
                  e.currentTarget.style.boxShadow = "0 2px 8px rgba(15, 23, 42, 0.02)";
                }}
                onClick={() => {
                  if (typeof onSendMessage === "function") {
                    onSendMessage(item.text);
                    return;
                  }
                  window.dispatchEvent(new CustomEvent("set-chat-input", { detail: item.text }));
                }}
              >
                <span style={{ opacity: 0.8, display: "flex", color: "inherit" }}>{item.icon}</span>
                <span style={{ fontWeight: 500 }}>{item.text}</span>
              </div>
            ))}
          </div>

        </div>
      </div>
    </div>
  );
}
