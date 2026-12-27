import type { LucideIcon } from 'lucide-react';

export const overviewCardClassName =
  'work-panel min-w-0 px-4 py-3';

export const overviewInnerPanelClassName =
  'text-xs text-slate-400';

type OverviewCardHeaderProps = {
  icon: LucideIcon;
  title: string;
  iconAccentClassName: string;
  iconClassName: string;
};

export function OverviewCardHeader({
  icon: Icon,
  title,
  iconAccentClassName,
  iconClassName,
}: OverviewCardHeaderProps) {
  return (
    <div className="flex items-center gap-2 mb-2.5">
      <div className={`p-1.5 rounded-lg transition-colors ${iconAccentClassName}`}>
        <Icon className={`w-4 h-4 ${iconClassName}`} />
      </div>
      <h3 className="font-semibold text-slate-200 text-sm">{title}</h3>
    </div>
  );
}
