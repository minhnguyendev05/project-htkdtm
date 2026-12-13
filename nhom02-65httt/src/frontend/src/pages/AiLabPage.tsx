import { useEffect, useState } from 'react';
import {
  BrainCircuit,
  Loader2,
  Play,
  RefreshCw,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Bar,
} from 'recharts';
import { useAuth } from '@/auth/AuthContext';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  DemoBadge,
  ErrorState,
  Field,
  Input,
  KpiCard,
  LoadingState,
  PageHeader,
  Select,
  StatusPill,
} from '@/components/ui/primitives';
import { ChartLegend, ChartSurface, ChartTable } from '@/components/ui/chart';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { useAsync } from '@/hooks/useAsync';
import {
  getClosedLoopEvaluations,
  getModelRunsSummary,
  listChannels,
  listModelRuns,
  listProducts,
  simulatePricing,
  trainModelRuns,
} from '@/mocks/api';
import { dateTime, money, percent, quantity } from '@/lib/format';
import type {
  ClosedLoopItem,
  ModelRunItem,
  PricingSimulateResult,
  SimulationPoint,
} from '@/types/domain';

function WhatIfTip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload?: SimulationPoint }[];
}) {
  const pt = payload?.[0]?.payload;
  if (!active || !pt) return null;
  return (
    <div className="rounded-[var(--radius-control)] border border-border bg-surface px-3 py-2 text-xs shadow-lg">
      <p className="font-semibold text-ink">{money(pt.price)}</p>
      <p className="tnum text-muted">Nhu cầu dự báo: {pt.predictedDemand.toFixed(1)} sp/ngày</p>
      <p className="tnum text-success">Lợi nhuận kỳ vọng: {money(pt.expectedProfit)}</p>
      <p className="tnum text-primary">Biên ước tính: {percent(pt.expectedMargin, 1)}</p>
    </div>
  );
}

export function AiLabPage() {
  const { has } = useAuth();
  const canTrain = has('pricing.run');

  const { data, loading, error, reload } = useAsync(
    () =>
      Promise.all([
        getModelRunsSummary(),
        listModelRuns(20),
        getClosedLoopEvaluations(14),
        listProducts({ pageSize: 100 }),
        listChannels(),
      ]).then(([summary, runs, closedLoop, products, channels]) => ({
        summary,
        runs,
        closedLoop,
        products: products.data,
        channels,
      })),
    [],
  );

  const [training, setTraining] = useState(false);
  const [trainMsg, setTrainMsg] = useState<string | null>(null);
  const [skuId, setSkuId] = useState('');
  const [channelId, setChannelId] = useState('');
  const [targetMarginPct, setTargetMarginPct] = useState(18);
  const [elasticity, setElasticity] = useState(-1.2);
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<PricingSimulateResult | null>(null);

  useEffect(() => {
    if (!data) return;
    if (!skuId && data.products.length > 0) setSkuId(data.products[0]!.id);
    if (!channelId && data.channels.length > 0) {
      const shopee = data.channels.find((c) => c.code === 'SHOPEE') ?? data.channels[0]!;
      setChannelId(shopee.id);
    }
  }, [data, skuId, channelId]);

  useEffect(() => {
    if (!skuId || !channelId) return;
    let active = true;
    setSimBusy(true);
    setSimError(null);
    simulatePricing({
      skuId,
      channelId,
      targetMargin: Math.max(0.02, Math.min(0.6, targetMarginPct / 100)),
      elasticity,
    })
      .then((res) => {
        if (active) setSimResult(res);
      })
      .catch((err) => {
        if (active) {
          setSimError(err instanceof Error ? err.message : 'Không mô phỏng được đường cong giá.');
        }
      })
      .finally(() => {
        if (active) setSimBusy(false);
      });
    return () => {
      active = false;
    };
  }, [skuId, channelId, targetMarginPct, elasticity]);

  async function onRetrain() {
    setTraining(true);
    setTrainMsg(null);
    try {
      const runs = await trainModelRuns({ splitRatio: 0.8 });
      const summary = runs
        .map((r) => `${r.modelName}: MAE=${r.mae.toFixed(2)}, RMSE=${r.rmse.toFixed(2)}`)
        .join(' · ');
      setTrainMsg(`Đã huấn luyện lại (Time-based Split 80/20): ${summary}`);
      reload();
    } catch (err) {
      setTrainMsg(err instanceof Error ? err.message : 'Không huấn luyện lại được mô hình.');
    } finally {
      setTraining(false);
    }
  }

  async function onRunSimulate() {
    if (!skuId || !channelId) return;
    setSimBusy(true);
    setSimError(null);
    try {
      const res = await simulatePricing({
        skuId,
        channelId,
        targetMargin: Math.max(0.02, Math.min(0.6, targetMarginPct / 100)),
        elasticity,
      });
      setSimResult(res);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : 'Không mô phỏng được đường cong giá.');
    } finally {
      setSimBusy(false);
    }
  }

  if (loading && !data) return <LoadingState label="Đang tải mô hình AI & Digital Twin…" />;
  if (error || !data) return <ErrorState message={error ?? 'Không tải được dữ liệu AI.'} onRetry={reload} />;

  const { summary, runs, closedLoop, products, channels } = data;
  const lrLatest = summary.latestRuns.find((r) => r.algorithmType === 'LINEAR_REGRESSION');
  const xgbLatest = summary.latestRuns.find((r) => r.algorithmType === 'XGBOOST');

  const runCols: Column<ModelRunItem>[] = [
    {
      key: 'name',
      header: 'Mô hình',
      render: (r) => (
        <div>
          <p className="font-medium text-ink">{r.modelName}</p>
          <p className="font-mono text-[11px] text-muted">
            {r.algorithmType} · {r.modelVersion}
          </p>
        </div>
      ),
    },
    {
      key: 'samples',
      header: 'Train / Test',
      align: 'right',
      render: (r) => (
        <span className="tnum text-xs text-muted">
          {quantity(r.trainSamples)} / {quantity(r.testSamples)}
        </span>
      ),
    },
    {
      key: 'mae',
      header: 'MAE',
      align: 'right',
      sortable: true,
      sortValue: (r) => r.mae,
      render: (r) => <span className="tnum font-medium">{r.mae.toFixed(4)}</span>,
    },
    {
      key: 'rmse',
      header: 'RMSE',
      align: 'right',
      sortable: true,
      sortValue: (r) => r.rmse,
      render: (r) => <span className="tnum font-medium">{r.rmse.toFixed(4)}</span>,
    },
    {
      key: 'features',
      header: 'Đặc trưng',
      render: (r) => (
        <span className="text-xs text-muted">
          {r.featureColumnsJson.length} features ({r.featureColumnsJson.slice(0, 3).join(', ')}…)
        </span>
      ),
    },
    {
      key: 'trained',
      header: 'Thời điểm',
      align: 'right',
      render: (r) => <span className="tnum text-muted">{dateTime(r.trainedAt)}</span>,
    },
  ];

  const simCols: Column<SimulationPoint>[] = [
    {
      key: 'price',
      header: 'Mức giá thử',
      align: 'right',
      render: (p) => <span className="tnum font-medium">{money(p.price)}</span>,
    },
    {
      key: 'floor',
      header: 'Giá sàn',
      render: (p) =>
        p.aboveFloor ? (
          <StatusPill tone="success">Đạt sàn</StatusPill>
        ) : (
          <StatusPill tone="danger">Dưới sàn</StatusPill>
        ),
    },
    {
      key: 'demand',
      header: 'Sản lượng/ngày',
      align: 'right',
      render: (p) => <span className="tnum">{p.predictedDemand.toFixed(1)}</span>,
    },
    {
      key: 'revenue',
      header: 'Doanh thu kỳ vọng',
      align: 'right',
      render: (p) => <span className="tnum text-muted">{money(p.expectedRevenue)}</span>,
    },
    {
      key: 'profit',
      header: 'Lợi nhuận kỳ vọng',
      align: 'right',
      render: (p) => <span className="tnum font-medium text-success">{money(p.expectedProfit)}</span>,
    },
    {
      key: 'margin',
      header: 'Biên',
      align: 'right',
      render: (p) => <span className="tnum">{percent(p.expectedMargin, 1)}</span>,
    },
  ];

  const closedLoopCols: Column<ClosedLoopItem>[] = [
    {
      key: 'sku',
      header: 'SKU',
      render: (c) => <span className="font-mono text-xs font-medium">{c.skuCode}</span>,
    },
    { key: 'channel', header: 'Kênh', render: (c) => c.channelName },
    {
      key: 'price',
      header: 'Giá đề xuất',
      align: 'right',
      render: (c) => <span className="tnum">{money(c.recommendedPrice)}</span>,
    },
    {
      key: 'pred',
      header: 'Dự báo/ngày',
      align: 'right',
      render: (c) => <span className="tnum">{c.predictedDemand.toFixed(1)}</span>,
    },
    {
      key: 'actual',
      header: 'Thực tế/ngày',
      align: 'right',
      render: (c) => <span className="tnum font-medium">{c.actualAvgDailyDemand.toFixed(1)}</span>,
    },
    {
      key: 'err',
      header: 'Sai số (%)',
      align: 'right',
      render: (c) => <span className="tnum text-muted">{c.percentageError.toFixed(1)}%</span>,
    },
    {
      key: 'days',
      header: 'Số ngày',
      align: 'right',
      render: (c) => <span className="tnum">{c.salesDaysObserved}</span>,
    },
  ];

  return (
    <>
      <PageHeader
        title="Mô hình AI & Mô phỏng What-If"
        description="Đối chiếu Linear Regression vs XGBoost Regressor (Time-based Split), mô phỏng đường cong giá Digital Twin và đánh giá sai số Closed-Loop."
        actions={
          <>
            <DemoBadge />
            {canTrain ? (
              <Button variant="primary" size="sm" onClick={onRetrain} disabled={training}>
                {training ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="size-4" aria-hidden="true" />
                )}
                {training ? 'Đang huấn luyện…' : 'Huấn luyện lại mô hình'}
              </Button>
            ) : null}
          </>
        }
      />

      {trainMsg ? (
        <p
          role="status"
          className="mb-4 rounded-[var(--radius-control)] border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-ink"
        >
          {trainMsg}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Mô hình tốt nhất"
          value={summary.bestModelName ?? 'Chưa có'}
          hint={
            summary.rmseImprovementPct != null
              ? `Giảm ${percent(summary.rmseImprovementPct, 1)} RMSE so với Baseline`
              : 'Time-based Split 80/20'
          }
          tone="success"
          icon={<BrainCircuit className="size-4" />}
        />
        <KpiCard
          label="XGBoost (MAE / RMSE)"
          value={xgbLatest ? `${xgbLatest.mae.toFixed(2)} / ${xgbLatest.rmse.toFixed(2)}` : '—'}
          hint={
            xgbLatest
              ? `${quantity(xgbLatest.trainSamples)} train · ${quantity(xgbLatest.testSamples)} test`
              : 'Chưa huấn luyện'
          }
          tone="info"
        />
        <KpiCard
          label="Linear Baseline (MAE / RMSE)"
          value={lrLatest ? `${lrLatest.mae.toFixed(2)} / ${lrLatest.rmse.toFixed(2)}` : '—'}
          hint="Scikit-learn LinearRegression"
        />
        <KpiCard
          label="Closed-Loop (14 ngày)"
          value={
            closedLoop.evaluatedCount > 0
              ? `${closedLoop.evaluatedCount} SKU · MAE ${closedLoop.mae.toFixed(2)}`
              : 'Chờ dữ liệu sau duyệt'
          }
          hint={`${closedLoop.withinToleranceCount} SKU trong ngưỡng dung sai`}
          icon={<TrendingUp className="size-4" />}
        />
      </div>

      <Card className="mt-4">
        <CardHeader
          title="Lịch sử huấn luyện & đối chiếu mô hình (model_runs)"
          subtitle="Đánh giá theo chuỗi thời gian (không rò rỉ dữ liệu tương lai)"
        />
        <DataTable
          columns={runCols}
          rows={runs}
          rowKey={(r) => r.id}
          caption="Danh sách lần huấn luyện mô hình"
          emptyMessage="Chưa có lịch sử huấn luyện."
        />
      </Card>

      <Card className="mt-4">
        <CardHeader
          title="Digital Twin What-If Simulator"
          subtitle="Thử nghiệm độ co giãn giá và tìm điểm giá tối đa hóa lợi nhuận kỳ vọng"
          action={<SlidersHorizontal className="size-4 text-muted" aria-hidden="true" />}
        />
        <CardBody>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <Field label="Sản phẩm (SKU)" htmlFor="sim-sku">
              <Select
                id="sim-sku"
                value={skuId}
                onChange={(e) => setSkuId(e.target.value)}
                className="truncate"
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.skuCode} · {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Kênh bán" htmlFor="sim-channel">
              <Select id="sim-channel" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({percent(c.feeRate, 1)})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Biên tối thiểu (%)" htmlFor="sim-margin">
              <Input
                id="sim-margin"
                type="number"
                min={2}
                max={60}
                value={targetMarginPct}
                onChange={(e) => setTargetMarginPct(Number(e.target.value) || 12)}
              />
            </Field>
            <Field label={`Độ co giãn giá: ${elasticity.toFixed(1)}`} htmlFor="sim-elasticity">
              <div className="flex h-9 items-center gap-2">
                <input
                  id="sim-elasticity"
                  type="range"
                  min={-3.0}
                  max={-0.3}
                  step={0.1}
                  value={elasticity}
                  onChange={(e) => setElasticity(Number(e.target.value))}
                  className="w-full accent-[var(--color-primary)]"
                />
                <Button variant="secondary" size="sm" onClick={onRunSimulate} disabled={simBusy}>
                  <Play className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </Field>
          </div>

          {simError ? (
            <p className="mt-3 rounded-[var(--radius-control)] bg-danger/10 px-3 py-2 text-xs text-danger">
              {simError}
            </p>
          ) : simResult ? (
            <div className="mt-4 space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <StatusPill tone="neutral">Giá hiện tại: {money(simResult.currentPrice)}</StatusPill>
                <StatusPill tone="warning">
                  Giá sàn Pmin: {simResult.floorPrice != null ? money(simResult.floorPrice) : '—'}
                </StatusPill>
                <StatusPill tone="info">
                  Trung vị đối thủ: {simResult.competitorMedian != null ? money(simResult.competitorMedian) : 'Chưa có'}
                </StatusPill>
                <StatusPill tone="success">
                  Giá tối ưu What-If: {simResult.optimalPrice != null ? money(simResult.optimalPrice) : '—'}
                </StatusPill>
              </div>

              <ChartLegend
                items={[
                  { label: 'Lợi nhuận kỳ vọng (VND)', color: '#15803D' },
                  { label: 'Nhu cầu dự báo (sp/ngày)', color: '#1D4ED8' },
                ]}
              />
              <ChartSurface
                label="Đường cong lợi nhuận và sản lượng theo mức giá thử"
                height={260}
                table={
                  <ChartTable
                    caption="Điểm giá What-If"
                    head={['Giá', 'Sản lượng/ngày', 'Lợi nhuận']}
                    rows={simResult.points.map((pt) => [
                      money(pt.price),
                      pt.predictedDemand.toFixed(1),
                      money(pt.expectedProfit),
                    ])}
                  />
                }
              >
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={simResult.points} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#E4E7EC" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="price"
                      tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
                      tick={{ fontSize: 11, fill: '#667085' }}
                    />
                    <YAxis
                      yAxisId="left"
                      tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
                      tick={{ fontSize: 11, fill: '#667085' }}
                      width={52}
                    />
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={{ fontSize: 11, fill: '#667085' }}
                      width={40}
                    />
                    <Tooltip content={<WhatIfTip />} />
                    <Bar
                      yAxisId="left"
                      dataKey="expectedProfit"
                      name="Lợi nhuận"
                      fill="#15803D"
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="predictedDemand"
                      name="Nhu cầu"
                      stroke="#1D4ED8"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </ChartSurface>

              <DataTable
                columns={simCols}
                rows={simResult.points}
                rowKey={(p) => String(p.price)}
                caption="Chi tiết các mức giá mô phỏng"
                compact
              />
            </div>
          ) : null}
        </CardBody>
      </Card>

      <Card className="mt-4">
        <CardHeader
          title="Đánh giá Closed-Loop (Dự báo vs Thực tế sau đồng bộ)"
          subtitle="Đối chiếu sản lượng dự báo của các đề xuất đã thực thi với SalesRecord thực tế"
        />
        <DataTable
          columns={closedLoopCols}
          rows={closedLoop.items}
          rowKey={(c) => c.recommendationId}
          caption="Đánh giá Closed-Loop"
          emptyMessage="Chưa có giao dịch bán hàng mới phát sinh sau thời điểm thực thi đề xuất để đối chiếu."
        />
      </Card>
    </>
  );
}
