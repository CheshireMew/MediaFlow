import { ActivitySquare, HardDrive } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTaskMonitorOverview } from './useTaskMonitorOverview';
import {
    OverviewCardHeader,
    overviewCardClassName,
    overviewInnerPanelClassName,
} from './overviewCardPrimitives';

const statBadgeClassNames = {
    pending: 'text-amber-300',
    running: 'text-indigo-300',
    paused: 'text-slate-300',
} as const;

const statusClassNames = {
    ready: {
        dot: 'bg-emerald-500',
        text: 'text-emerald-400',
    },
    waiting: {
        dot: 'bg-rose-500',
        text: 'text-rose-400',
    },
} as const;

export const TaskMonitorOverviewCards = () => {
    const { t } = useTranslation(['dashboard', 'taskmonitor']);
    const {
        connected,
        executionBadges,
        remoteTasksReady,
        summary,
    } = useTaskMonitorOverview();
    const taskFeedReady = connected && remoteTasksReady;

    const taskStats = [
        { key: 'pending', label: t('dashboard:taskOverview.queue'), value: summary.pending },
        { key: 'running', label: t('dashboard:taskOverview.running'), value: summary.running },
        { key: 'paused', label: t('dashboard:taskOverview.paused'), value: summary.paused },
    ] as const;

    return (
        <>
            <section className={overviewCardClassName}>
                <OverviewCardHeader
                    icon={ActivitySquare}
                    title={t('dashboard:taskOverview.title')}
                    iconAccentClassName="bg-indigo-500/10 group-hover:bg-indigo-500/20"
                    iconClassName="text-indigo-300"
                />
                <div className="grid grid-cols-3 gap-2">
                    {taskStats.map((item) => (
                        <div key={item.key} className={`min-w-0 flex flex-col gap-2 ${statBadgeClassNames[item.key]}`}>
                            <div className="text-xs break-words">{item.label}</div>
                            <div className="text-xl font-semibold text-white leading-none tabular-nums">{item.value}</div>
                        </div>
                    ))}
                </div>
            </section>

            <section className={overviewCardClassName}>
                <OverviewCardHeader
                    icon={HardDrive}
                    title={t('dashboard:runtimeOverview.title')}
                    iconAccentClassName="bg-cyan-500/10 group-hover:bg-cyan-500/20"
                    iconClassName="text-cyan-300"
                />
                <div className={`space-y-1.5 ${overviewInnerPanelClassName}`}>
                    <div className={`flex items-center min-h-5 gap-1.5 ${taskFeedReady ? statusClassNames.ready.text : statusClassNames.waiting.text}`}>
                        <span className={`rounded-full h-2 w-2 shrink-0 ${taskFeedReady ? statusClassNames.ready.dot : statusClassNames.waiting.dot}`} />
                        {t('taskmonitor:status.tasks')}: {taskFeedReady ? t('taskmonitor:status.ready') : t('taskmonitor:status.waiting')}
                    </div>
                    <div aria-label={t('dashboard:taskOverview.execution')} role="group" className="flex flex-wrap gap-1.5">
                        {executionBadges.length > 0 ? (
                            executionBadges.map((badge) => (
                                <span key={badge.key} className={`px-1.5 py-0.5 rounded-md border text-xs font-mono ${badge.className}`}>
                                    {badge.label} {badge.count}
                                </span>
                            ))
                        ) : (
                            <span className="text-xs text-slate-400">{t('dashboard:taskOverview.executionIdle')}</span>
                        )}
                    </div>
                </div>
            </section>
        </>
    );
};
