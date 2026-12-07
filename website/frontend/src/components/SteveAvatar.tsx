import { Bot } from "lucide-react";

export function SteveAvatar({ size = 48 }: { size?: number }) {
  return <Bot className="steve-avatar" aria-label="助手头像" size={size} />;
}
