import React from "react";

interface LoginCoverProps {
  coverOut: boolean;
  coverHidden: boolean;
  signingIn: boolean;
  error: string | null;
  onSignIn: () => void;
}

export const LoginCover: React.FC<LoginCoverProps> = ({
  coverOut,
  coverHidden,
  signingIn,
  error,
  onSignIn,
}) => {
  if (coverHidden) return null;

  return (
    <div id="cover" className={coverOut ? "out" : ""}>
      <div className="cover-blob" aria-hidden="true" />
      <div className="cover-inner">
        <div className="mb-7">
          <div className="cover-mark" aria-label="Jobber">
            <span>J</span>
            <span>o</span>
            <span>b</span>
            <span>b</span>
            <span>e</span>
            <span>r</span>
          </div>
          <p className="cover-sub">
            <span className="text-[#8A8A8E]">European SWE roles &amp; pipeline,</span>{" "}
            <span className="text-[#0B0B0C] font-medium">in one place.</span>
          </p>
        </div>

        <div className="cover-cta-wrap lj-card p-6 text-left space-y-4">
          <div>
            <h2 className="text-base font-semibold tracking-[-0.02em] text-[#0B0B0C]">
              Sign in to Jobber
            </h2>
            <p className="text-xs text-[#6A6A74] mt-0.5">
              Access your saved SWE roles, pipeline stages, and tailored CV drafts.
            </p>
          </div>

          <button
            id="cover-signin"
            type="button"
            disabled={signingIn}
            onClick={onSignIn}
            className="cover-cta w-full"
          >
            {signingIn ? "Opening sign-in…" : "Sign in"}
            <span className="cta-arrows" aria-hidden="true">
              <i>&rarr;</i>
              <i>&rarr;</i>
            </span>
          </button>

          {error && (
            <p
              id="cover-error"
              role="alert"
              className="text-xs text-[#DC2626] bg-[#FEF2F2] rounded-xl px-3 py-2 leading-relaxed"
            >
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
