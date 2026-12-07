import { Box, ScanLine } from "lucide-react";

export function RobotThumbnail({ laboratory = false, className = "" }: {
  laboratory?: boolean;
  className?: string;
}) {
  const Icon = laboratory ? ScanLine : Box;
  return <div className={`robot-thumbnail ${className}`} aria-label="模拟构型">
    <Icon size={36} aria-hidden="true" />
  </div>;
}
