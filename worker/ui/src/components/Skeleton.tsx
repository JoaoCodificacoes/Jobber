import React from "react";

export const Skeleton: React.FC<{ className?: string }> = ({ className = "" }) => (
  <div
    aria-hidden="true"
    className={["skeleton rounded-lg", className].join(" ").trim()}
  />
);

export const SkeletonText: React.FC<{
  lines?: number;
  className?: string;
  lineClassName?: string;
}> = ({ lines = 3, className = "", lineClassName = "" }) => (
  <div className={["space-y-1.5", className].join(" ").trim()}>
    {Array.from({ length: lines }).map((_, i) => (
      <Skeleton
        key={i}
        className={[
          "h-3",
          i === lines - 1 ? "w-2/3" : "w-full",
          lineClassName,
        ]
          .join(" ")
          .trim()}
      />
    ))}
  </div>
);

export const SkeletonPill: React.FC<{ className?: string }> = ({
  className = "",
}) => (
  <Skeleton className={["h-3.5 w-7 !rounded-full", className].join(" ").trim()} />
);

export const DiscoverCardSkeleton: React.FC = () => (
  <div className="lj-card p-5 flex flex-col justify-between gap-4" aria-hidden="true">
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Skeleton className="w-10 h-10 shrink-0 !rounded-[26%]" />
          <div className="space-y-1.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-2.5 w-16" />
          </div>
        </div>
        <Skeleton className="h-6 w-16 !rounded-full" />
      </div>
      <Skeleton className="h-4 w-4/5" />
      <div className="flex flex-wrap gap-1.5 pt-0.5">
        <Skeleton className="h-5 w-14 !rounded-full" />
        <Skeleton className="h-5 w-12 !rounded-full" />
        <Skeleton className="h-5 w-16 !rounded-full" />
      </div>
    </div>
    <div className="flex items-center gap-2 pt-3 border-t border-[#11111A]/[0.06]">
      <Skeleton className="h-10 w-16 !rounded-full" />
      <Skeleton className="h-10 flex-1 !rounded-full" />
    </div>
  </div>
);

export const PipelineCardSkeleton: React.FC<{ isOffer?: boolean }> = ({
  isOffer = false,
}) => (
  <div
    aria-hidden="true"
    className={[
      "p-card p-4 space-y-2",
      isOffer ? "cobalt-grad" : "",
    ].join(" ")}
  >
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <Skeleton className="w-6 h-6 shrink-0 !rounded-[26%]" />
        <Skeleton className="h-3 w-20" />
      </div>
      <Skeleton className="h-3 w-10" />
    </div>
    <Skeleton className="h-3.5 w-4/5" />
    <Skeleton className="h-2.5 w-1/2" />
    <Skeleton className="h-6 w-full !rounded-xl" />
    <div className="flex items-center justify-between pt-1">
      <Skeleton className="h-2.5 w-14" />
      <Skeleton className="h-2.5 w-6" />
    </div>
  </div>
);

export const DraftRowSkeleton: React.FC = () => (
  <div
    className="lj-card p-5 flex flex-wrap items-center justify-between gap-4"
    aria-hidden="true"
  >
    <div className="flex items-center gap-3 min-w-0">
      <Skeleton className="w-9 h-9 shrink-0 !rounded-[26%]" />
      <div className="space-y-1.5">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-2.5 w-56" />
      </div>
    </div>
    <div className="flex items-center gap-2">
      <Skeleton className="h-8 w-20 !rounded-full" />
      <Skeleton className="h-8 w-24 !rounded-full" />
      <Skeleton className="h-8 w-28 !rounded-full" />
    </div>
  </div>
);

export const SettingsProvidersSkeleton: React.FC = () => (
  <div className="space-y-2.5" aria-hidden="true">
    {[0, 1].map((i) => (
      <div
        key={i}
        className="flex items-center justify-between gap-3 rounded-2xl bg-[#F4F4F6] px-4 py-3"
      >
        <div className="space-y-1.5">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-2.5 w-44" />
        </div>
        <Skeleton className="h-7 w-20 !rounded-full" />
      </div>
    ))}
  </div>
);

export const SettingsProfileSkeleton: React.FC = () => (
  <div className="space-y-4" aria-hidden="true">
    <div className="space-y-1.5">
      <Skeleton className="h-2.5 w-20" />
      <Skeleton className="h-20 w-full !rounded-2xl" />
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="h-2.5 w-24" />
          <Skeleton className="h-9 w-full !rounded-xl" />
        </div>
      ))}
    </div>
    <div className="flex items-center gap-3 pt-1">
      <Skeleton className="h-10 w-28 !rounded-full" />
      <div className="flex gap-3">
        <Skeleton className="h-8 w-20 !rounded-full" />
        <Skeleton className="h-8 w-20 !rounded-full" />
        <Skeleton className="h-8 w-20 !rounded-full" />
      </div>
    </div>
  </div>
);

export const ChatThinkingSkeleton: React.FC = () => (
  <div className="bg-[#F4F4F6] rounded-2xl px-4 py-3.5 mr-12 space-y-2" aria-hidden="true">
    <div className="flex items-center gap-2">
      <Skeleton className="h-2.5 w-10" />
      <Skeleton className="h-3.5 w-16 !rounded-full" />
    </div>
    <Skeleton className="h-3 w-11/12" />
    <Skeleton className="h-3 w-3/4" />
  </div>
);
