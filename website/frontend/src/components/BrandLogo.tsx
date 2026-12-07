export function BrandLogo() {
  return (
    <a className="brand" href="#home" aria-label="ROBOCRAFT 拼好机首页">
      <svg
        className="brand-symbol"
        viewBox="0 0 60 60"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M8 51 18 42"
          stroke="#8F83FF"
          strokeWidth="10"
          strokeLinecap="round"
        />
        <path
          d="m18 47 20-18-14-14"
          stroke="#F5F3FF"
          strokeWidth="11"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="m22 15 10-9"
          stroke="#FF861F"
          strokeWidth="11"
          strokeLinecap="round"
        />
        <circle cx="22" cy="15" r="8.5" fill="#FF861F" />
        <circle cx="38" cy="29" r="8.5" fill="#F5F3FF" />
        <circle cx="18" cy="47" r="7" fill="#F5F3FF" />
        <g fill="var(--brand-joint-inset)">
          <circle cx="22" cy="15" r="2.75" />
          <circle cx="38" cy="29" r="3" />
          <circle cx="18" cy="47" r="2.5" />
        </g>
      </svg>
      <span className="brand-wordmark">
        <strong>拼好机</strong>
        <small lang="en">ROBOCRAFT</small>
      </span>
    </a>
  );
}
