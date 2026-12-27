
import { useState, useEffect } from "react";
import { apiClient } from "../api/client";
import { useTranslation } from 'react-i18next';
import { TaskMonitor } from '../components/TaskMonitor';
import { Activity, Server } from 'lucide-react';
import { TaskMonitorOverviewCards } from '../components/task-monitor/TaskMonitorOverviewCards';
import { PageContent, PageHeader, PageShell } from '../components/ui/PageChrome';
import {
    OverviewCardHeader,
    overviewCardClassName,
    overviewInnerPanelClassName,
} from '../components/task-monitor/overviewCardPrimitives';
import { useTaskStatus } from '../context/taskContext';

export const DashboardPage = () => {
    const { t } = useTranslation('dashboard');
    const { connected, remoteTasksReady } = useTaskStatus();
    const [capacity, setCapacity] = useState<number | null>(null);
    useEffect(() => {
        if (!connected) return;
        let current = true;
        void apiClient.getQueueSummary().then(summary => {
            if (current) setCapacity(summary.max_concurrent);
        }).catch(() => { if (current) setCapacity(null); });
        return () => { current = false; };
    }, [connected]);
    const connectionState = connected
        ? 'online'
        : remoteTasksReady
            ? 'offline'
            : 'connecting';
    return (
        <PageShell padded={false} className="flex flex-col">
            <PageHeader
                icon={Activity}
                title={t('title')}
                subtitle={t('subtitle')}
            />

            <PageContent scroll className="flex flex-col">
            <div className="flex-none grid grid-cols-3 gap-3 mb-3">
                {/* System Stats */}
                <section className={overviewCardClassName}>
                    <OverviewCardHeader
                        icon={Server}
                        title={t('stats.systemStatus')}
                        iconAccentClassName="bg-emerald-500/10 group-hover:bg-emerald-500/20"
                        iconClassName="text-emerald-400"
                    />
                    <div className="space-y-1.5">
                        <div className={`${overviewInnerPanelClassName} flex flex-wrap items-center justify-between gap-1 min-h-5`}>
                            <span className="text-xs text-slate-400">{t('stats.backendConnection')}</span>
                            <span
                                aria-live="polite"
                                className={`text-xs font-medium px-2 py-0.5 rounded-full border ${
                                    connected
                                        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                        : remoteTasksReady
                                            ? 'bg-rose-500/10 text-rose-300 border-rose-500/20'
                                            : 'bg-amber-500/10 text-amber-300 border-amber-500/20'
                                }`}
                            >
                                {t(`stats.${connectionState}`)}
                            </span>
                        </div>
                        <div className={`${overviewInnerPanelClassName} flex flex-wrap items-center justify-between gap-1 min-h-5`}>
                            <span className="text-xs text-slate-400">{t('stats.computeResources')}</span>
                            <span className="text-xs font-medium text-slate-300">{connected && capacity != null ? capacity : '—'}</span>
                        </div>
                    </div>
                </section>
                
                <TaskMonitorOverviewCards />
            </div>

            <div className="flex-1 min-h-[240px] flex flex-col">
                {/* Global Monitor - Shows all tasks */}
                <TaskMonitor showHeaderOverview={false} />
            </div>
            </PageContent>
        </PageShell>
    );
};
