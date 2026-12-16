import type { InitialDashboardData } from '@/components/dashboard/dashboard-client'

export const dashboard: InitialDashboardData = {
  from: '2026-12-09',
  to: '2026-12-15',
  kpi: {
    adCost: 1477653,
    roas: 536,
    revenue: 7921347,
    ctr: 1,
    cvr: 5,
    prevAdCost: 1050000,
    prevRoas: 541,
    prevRevenue: 5681234,
    prevCtr: 1,
    prevCvr: 4,
    wow: { adCost: 40.7, roas: -0.9, revenue: 39.4, ctr: 0, cvr: 25 },
  },
  campaigns: [
    {
      id: 'demo',
      name: 'QA',
      displayName: '광고 캠페인 LONG-CAMPAIGN-NAME-00000000000000000000000000000',
      adTypes: ['광고'],
      metrics: { totalAdCost: 1477653, totalRevenue: 7921347, avgRoas: 536 },
      prevMetrics: { totalAdCost: 1050000, totalRevenue: 5681234, avgRoas: 541 },
      currentTarget: { dailyBudget: 200000, targetRoas: 500 },
      summary: { budgetUtilization: 105, roasAchievement: 107 },
      minDate: '2026-12-09',
      maxDate: '2026-12-15',
    },
    {
      id: 'no-target',
      name: '목표 없음',
      displayName: '목표 없음',
      adTypes: ['광고'],
      metrics: { totalAdCost: 123456789, totalRevenue: 987654321, avgRoas: null },
      prevMetrics: { totalAdCost: 0, totalRevenue: 0, avgRoas: null },
      currentTarget: null,
      minDate: '2026-12-09',
      maxDate: '2026-12-13',
    },
  ],
}
