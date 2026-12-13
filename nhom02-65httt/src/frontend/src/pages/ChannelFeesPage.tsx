import { useState } from 'react';
import { Pencil, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import {
  Button,
  Card,
  DemoBadge,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  StatusPill,
} from '@/components/ui/primitives';
import { Modal } from '@/components/ui/Modal';
import { useAsync } from '@/hooks/useAsync';
import { listChannelFees, updateChannelFees } from '@/mocks/api';
import { dateOnly, percent } from '@/lib/format';
import type { ChannelFee } from '@/types/domain';

export function ChannelFeesPage() {
  const { has } = useAuth();
  const canEdit = has('settings.write');
  const { data, loading, error, reload } = useAsync(() => listChannelFees(), []);

  const [editing, setEditing] = useState<ChannelFee | null>(null);
  const [platPct, setPlatPct] = useState('0');
  const [payPct, setPayPct] = useState('0');
  const [svcPct, setSvcPct] = useState('0');
  const [sourceText, setSourceText] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function openEdit(fee: ChannelFee) {
    setErr(null);
    setPlatPct(String(Math.round((fee.components[0]?.value ?? 0) * 1000) / 10));
    setPayPct(String(Math.round((fee.components[1]?.value ?? 0) * 1000) / 10));
    setSvcPct(String(Math.round((fee.components[2]?.value ?? 0) * 1000) / 10));
    setSourceText(fee.source);
    setEditing(fee);
  }

  async function onSaveFees() {
    if (!editing) return;
    const p1 = Number(platPct) / 100;
    const p2 = Number(payPct) / 100;
    const p3 = Number(svcPct) / 100;
    if (p1 < 0 || p2 < 0 || p3 < 0 || p1 + p2 + p3 >= 1) {
      setErr('Tỷ lệ phí từng phần phải >= 0% và tổng nhỏ hơn 100%.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      await updateChannelFees(editing.channelId, {
        platformFeeRate: p1,
        paymentFeeRate: p2,
        serviceFeeRate: p3,
        source: sourceText.trim() || undefined,
      });
      setEditing(null);
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không cập nhật được cấu hình phí.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Cấu hình phí kênh"
        description="Phí nền tảng, thanh toán và affiliate được khai báo theo kênh. Phí chưa xác minh phải xác nhận trước khi chạy live."
        actions={<DemoBadge />}
      />

      <div className="mb-4 flex items-start gap-2 rounded-[var(--radius-card)] border border-warning/30 bg-warning/5 px-4 py-3 text-sm text-ink">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        <p>
          Phí dùng để tính giá sàn và lợi nhuận ước tính. Không cộng phí vào giá vốn để tránh
          tính hai lần (BUSINESS_RULES BR-004).
        </p>
      </div>

      {loading && !data ? (
        <LoadingState />
      ) : error || !data ? (
        <ErrorState message={error ?? 'Không tải được cấu hình phí.'} onRetry={reload} />
      ) : (
        <div className="space-y-4">
          {data.map((fee) => {
            const unverified = fee.components.filter((c) => !c.verified);
            return (
              <Card key={fee.channelId}>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
                  <div>
                    <h2 className="text-sm font-semibold text-ink">{fee.channelName}</h2>
                    <p className="mt-0.5 text-xs text-muted">
                      Hiệu lực từ {dateOnly(fee.effectiveFrom)} · Nguồn: {fee.source}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <p className="tnum text-lg font-semibold text-ink">
                      {percent(fee.totalRate, 1)}
                    </p>
                    {unverified.length > 0 ? (
                      <StatusPill tone="warning">Chưa xác minh</StatusPill>
                    ) : (
                      <StatusPill tone="success">Đã xác minh</StatusPill>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-sm">
                    <caption className="sr-only">
                      Thành phần phí của {fee.channelName}
                    </caption>
                    <thead>
                      <tr className="border-b border-border bg-surface-subtle text-xs text-muted">
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Thành phần
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Loại
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-right font-medium">
                          Giá trị
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">
                          Xác minh
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {fee.components.map((component) => (
                        <tr key={component.name} className="border-b border-border last:border-0">
                          <td className="px-4 py-2.5 text-ink">{component.name}</td>
                          <td className="px-4 py-2.5 text-muted">
                            {component.type === 'PERCENT' ? 'Tỷ lệ doanh thu' : 'Phí cố định'}
                          </td>
                          <td className="tnum px-4 py-2.5 text-right">
                            {component.type === 'PERCENT'
                              ? percent(component.value, 1)
                              : component.value}
                          </td>
                          <td className="px-4 py-2.5">
                            {component.verified ? (
                              <StatusPill tone="success">Đã xác minh</StatusPill>
                            ) : (
                              <StatusPill tone="warning">Chưa xác minh</StatusPill>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-3">
                  <p className="text-xs text-muted">
                    Chỉ Admin cập nhật được cấu hình phí · thay đổi được ghi audit log.
                  </p>
                  {canEdit ? (
                    <Button variant="secondary" size="sm" onClick={() => openEdit(fee)}>
                      <Pencil className="size-3.5" aria-hidden="true" />
                      Chỉnh sửa phí
                    </Button>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={editing !== null}
        title={`Cập nhật phí · ${editing?.channelName ?? ''}`}
        description="Thay đổi tỷ lệ phí nền tảng, thanh toán và dịch vụ sẽ áp dụng cho các lần tính giá sàn Pmin tiếp theo."
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setEditing(null)}>
              Huỷ
            </Button>
            <Button variant="primary" size="sm" onClick={onSaveFees} disabled={saving}>
              {saving ? 'Đang lưu…' : 'Lưu biểu phí'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Phí nền tảng (%)" htmlFor="fee-plat">
            <Input id="fee-plat" type="number" min={0} max={50} step={0.1} value={platPct} onChange={(e) => setPlatPct(e.target.value)} />
          </Field>
          <Field label="Phí thanh toán (%)" htmlFor="fee-pay">
            <Input id="fee-pay" type="number" min={0} max={50} step={0.1} value={payPct} onChange={(e) => setPayPct(e.target.value)} />
          </Field>
          <Field label="Phí dịch vụ (%)" htmlFor="fee-svc">
            <Input id="fee-svc" type="number" min={0} max={50} step={0.1} value={svcPct} onChange={(e) => setSvcPct(e.target.value)} />
          </Field>
          <div className="sm:col-span-3">
            <Field label="Nguồn biểu phí" htmlFor="fee-source">
              <Input id="fee-source" value={sourceText} onChange={(e) => setSourceText(e.target.value)} />
            </Field>
          </div>
          {err ? <p className="sm:col-span-3 text-xs text-danger" role="alert">{err}</p> : null}
        </div>
      </Modal>
    </>
  );
}
