import type { SVGProps } from "react";
/** 三位参与者围成一圈；社区入口统一使用此图标，下载动作保留箭头。 */
export function CommunityIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {[0, 120, 240].map((angle) => (
        <g key={angle} transform={`rotate(${angle} 12 12)`}>
          <circle cx="12" cy="4.5" r="2.3" />
          <path d="M7.8 10.7v-.5c0-1.4 1.4-2.3 4.2-2.3s4.2.9 4.2 2.3v.5" />
        </g>
      ))}
    </svg>
  );
}
