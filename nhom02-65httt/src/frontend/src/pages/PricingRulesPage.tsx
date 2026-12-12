import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Pause, Pencil, Play, Plus, ShieldCheck } from 'lucide-react';
import {
  Button,
  Card,
  DemoBadge,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  StatusPill,
} from '@/components/ui/primitives';
import { Modal } from '@/components/ui/Modal';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { useAsync } from '@/hooks/useAsync';
import { createRule, listRules, setRuleStatus, updateRule } from '@/mocks/api';
import { useAuth } from '@/auth/AuthContext';
import { dateOnly, percent } from '@/lib/format';
import { ruleStatus, ruleTypeLabel } from '@/lib/status';
import type { PricingRule, RuleStatus, RuleType } from '@/types/domain';

export function PricingRulesPage() {
  const { has } = useAuth();
  const canWrite = has('rule.write');
  const { data, loading, error, reload } = useAsync(() => listRules(), []);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [modalRule, setModalRule] = useState<'new' | PricingRule | null>(null);
  const [name, setName] = useState('');
  const [ruleType, setRuleType] = useState<RuleType>('COMPETITOR_MATCH');
  const [priority, setPriority] = useState('25');
  const [scopeLabel, setScopeLabel] = useState('');
  const [minMarginPct, setMinMarginPct] = useState('15');
  const [maxChangePct, setMaxChangePct] = useState('15');
  const [approvalRequired, setApprovalRequired] = useState(true);
  const [statusVal, setStatusVal] = useState<RuleStatus>('ACTIVE');
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  function openNew() {
    setFormErr(null);
    setName('');
    setRuleType('COMPETITOR_MATCH');
    setPriority('25');
    setScopeLabel('Toàn bộ danh mục');
    setMinMarginPct('15');
    setMaxChangePct('15');
    setApprovalRequired(true);
    setStatusVal('ACTIVE');
    setModalRule('new');
  }

  function openEdit(r: PricingRule) {
    setFormErr(null);
    setName(r.name);
    setRuleType(r.ruleType);
    setPriority(String(r.priority));
    setScopeLabel(r.scopeLabel);
    setMinMarginPct(String(Math.round(r.minMargin * 1000) / 10));
    setMaxChangePct(String(Math.round(r.maxPriceChangePct * 1000) / 10));
    setApprovalRequired(r.approvalRequired);
    setStatusVal(r.status);
    setModalRule(r);
  }

  async function onSaveRule() {
    const mm = Number(minMarginPct) / 100;
    const mc = Number(maxChangePct) / 100;
    if (!name.trim() || !scopeLabel.trim() || !(mm >= 0 && mm < 1) || !(mc > 0 && mc <= 1)) {
      setFormErr('Vui lòng nhập đầy đủ tên, phạm vi và tỷ lệ biên/biến động hợp lệ.');
      return;
    }
    setSaving(true);
    setFormErr(null);
    try {
      if (modalRule === 'new') {
        const now = new Date();
        const end = new Date(now.getTime() + 60 * 86400_000);
        await createRule({
          name: name.trim(),
          ruleType,
          priority: Number(priority) || 25,
          scopeLabel: scopeLabel.trim(),
          minMargin: mm,
          maxPriceChangePct: mc,
          approvalRequired,
          status: statusVal,
          startsAt: now.toISOString(),
          endsAt: end.toISOString(),
        });
      } else if (modalRule) {
        await updateRule(modalRule.id, {
          name: name.trim(),
          ruleType,
          priority: Number(priority) || 25,
          scopeLabel: scopeLabel.trim(),
          minMargin: mm,
          maxPriceChangePct: mc,
          approvalRequired,
          status: statusVal,
        });
      }
      setModalRule(null);
      reload();
    } catch (e) {
      setFormErr(e instanceof Error ? e.message : 'Không lưu được quy tắc định giá.');
    } finally {
      setSaving(false);
    }
  }

  /** BUSINESS_RULES §3 — same priority + same scope must be reported, not auto-resolved. */
  const conflicts = useMemo(() => {
    const items = (data ?? []).filter((r) => r.status !== 'ARCHIVED');
    const pairs: { a: PricingRule; b: PricingRule }[] = [];
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i]!;
        const b = items[j]!;
        if (a.priority === b.priority && a.scopeLabel === b.scopeLabel) {
          pairs.push({ a, b });
        }
      }
    }
    return pairs;
  }, [data]);

  async function toggle(rule: PricingRule) {
    setBusyId(rule.id);
    setActionError(null);
    try {
      await setRuleStatus(rule.id, rule.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE');
      reload();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Không cập nhật được trạng thái quy tắc.',
      );
    } finally {
      setBusyId(null);
    }
  }

  const columns: Column<PricingRule>[] = [
    {
      key: 'name',
      header: 'Quy tắc',
      sortable: true,
      sortValue: (r) => r.name,
      render: (r) => (
        <div>
          <p className="font-medium text-ink">{r.name}</p>
          <p className="text-xs text-muted">{r.scopeLabel}</p>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Loại',
      render: (r) => (
        <StatusPill tone={r.ruleType === 'MARGIN_GUARD' ? 'danger' : 'neutral'}>
          {r.ruleType === 'MARGIN_GUARD' ? <ShieldCheck className="size-3" aria-hidden="true" /> : null}
          {ruleTypeLabel(r.ruleType)}
        </StatusPill>
      ),
    },
    {
      key: 'priority',
      header: 'Ưu tiên',
      align: 'right',
      sortable: true,
      sortValue: (r) => r.priority,
      render: (r) => <span className="tnum">{r.priority}</span>,
    },
    {
      key: 'minMargin',
      header: 'Biên tối thiểu',
      align: 'right',
      render: (r) => <span className="tnum">{percent(r.minMargin, 1)}</span>,
    },
    {
      key: 'maxChange',
      header: 'Δ tối đa',
      align: 'right',
      render: (r) => <span className="tnum">{percent(r.maxPriceChangePct, 0)}</span>,
    },
    {
      key: 'window',
      header: 'Hiệu lực',
      render: (r) => (
        <span className="tnum text-xs text-muted">
          {dateOnly(r.startsAt)} → {r.endsAt ? dateOnly(r.endsAt) : '∞'}
        </span>
      ),
    },
    {
      key: 'approval',
      header: 'Duyệt',
      render: (r) =>
        r.approvalRequired ? (
          <StatusPill tone="warning">Bắt buộc</StatusPill>
        ) : (
          <StatusPill tone="neutral">Không</StatusPill>
        ),
    },
    {
      key: 'status',
      header: 'Trạng thái',
      render: (r) => {
        const s = ruleStatus(r.status);
        return <StatusPill tone={s.tone}>{s.label}</StatusPill>;
      },
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (r) => {
        if (!canWrite) {
          return <span className="text-xs text-muted">—</span>;
        }
        if (r.ruleType === 'MARGIN_GUARD') {
          return (
            <Button size="sm" variant="ghost" onClick={() => openEdit(r)}>
              <Pencil className="size-3.5" aria-hidden="true" /> Sửa
            </Button>
          );
        }
        const activate = r.status !== 'ACTIVE';
        const blocked = r.status === 'ARCHIVED';
        return (
          <div className="flex items-center justify-end gap-1">
            <Button size="sm" variant="ghost" onClick={() => openEdit(r)}>
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              size="sm"
              variant={activate ? 'secondary' : 'ghost'}
              disabled={busyId === r.id || blocked}
              title={blocked ? 'Quy tắc đã lưu trữ' : undefined}
              onClick={() => toggle(r)}
            >
              {activate ? (
                <>
                  <Play className="size-3.5" aria-hidden="true" /> Bật
                </>
              ) : (
                <>
                  <Pause className="size-3.5" aria-hidden="true" /> Tạm dừng
                </>
              )}
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <>
      <PageHeader
        title="Pricing Rules"
        description="Rule ưu tiên cao chạy trước; Margin Guard là rào chắn cuối không thể bị ghi đè."
        actions={
          <>
            <DemoBadge />
            {canWrite ? (
              <Button variant="primary" size="sm" onClick={openNew}>
                <Plus className="size-4" aria-hidden="true" />
                Tạo quy tắc
              </Button>
            ) : null}
          </>
        }
      />

      <div
        className={`mb-4 flex items-start gap-2 rounded-[var(--radius-card)] border px-4 py-3 text-sm ${
          conflicts.length > 0
            ? 'border-warning/30 bg-warning/5 text-ink'
            : 'border-border bg-surface-subtle text-muted'
        }`}
      >
        {conflicts.length > 0 ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        ) : (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
        )}
        <div>
          <p className="font-medium text-ink">
            {conflicts.length > 0
              ? `${conflicts.length} xung đột ưu tiên cần xử lý`
              : 'Không phát hiện xung đột rule'}
          </p>
          {conflicts.length > 0 ? (
            <ul className="mt-1 space-y-0.5 text-xs">
              {conflicts.map(({ a, b }) => (
                <li key={`${a.id}-${b.id}`}>
                  “{a.name}” và “{b.name}” cùng ưu tiên {a.priority} trên cùng phạm vi — hệ thống
                  không tự chọn rule thắng.
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-0.5 text-xs">
              Kiểm tra dựa trên priority và phạm vi của các rule chưa lưu trữ.
            </p>
          )}
        </div>
      </div>

      {actionError ? (
        <p
          role="alert"
          className="mb-4 rounded-[var(--radius-control)] bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {actionError}
        </p>
      ) : null}

      <Card>
        {loading && !data ? (
          <LoadingState />
        ) : error || !data ? (
          <ErrorState message={error ?? 'Không tải được quy tắc.'} onRetry={reload} />
        ) : (
          <DataTable
            columns={columns}
            rows={data}
            rowKey={(r) => r.id}
            caption="Danh sách pricing rules"
            emptyMessage="Chưa có quy tắc."
          />
        )}
      </Card>

      <p className="mt-3 text-xs text-muted">
        Rule không thể bật nếu thiếu phạm vi, thời gian hiệu lực, biên tối thiểu hoặc giới hạn
        biến động (BUSINESS_RULES §3).
      </p>

      <Modal
        open={modalRule !== null}
        title={modalRule === 'new' ? 'Tạo quy tắc định giá' : `Chỉnh sửa · ${modalRule?.name ?? ''}`}
        onClose={() => setModalRule(null)}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setModalRule(null)}>
              Huỷ
            </Button>
            <Button variant="primary" size="sm" onClick={onSaveRule} disabled={saving}>
              {saving ? 'Đang lưu…' : 'Lưu quy tắc'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Tên quy tắc *" htmlFor="rule-name">
              <Input id="rule-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
          <Field label="Loại quy tắc" htmlFor="rule-type">
            <Select id="rule-type" value={ruleType} onChange={(e) => setRuleType(e.target.value as RuleType)}>
              <option value="MARGIN_GUARD">Bảo vệ biên (Margin Guard)</option>
              <option value="COMPETITOR_MATCH">Bám giá đối thủ</option>
              <option value="SKIMMING">Tối ưu lợi nhuận (Skimming)</option>
              <option value="FLASH_SALE">Flash Sale</option>
              <option value="CLEARANCE">Xả kho (Clearance)</option>
            </Select>
          </Field>
          <Field label="Độ ưu tiên (nhỏ = chạy trước)" htmlFor="rule-prio">
            <Input id="rule-prio" type="number" min={1} max={10000} value={priority} onChange={(e) => setPriority(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Phạm vi áp dụng *" htmlFor="rule-scope">
              <Input id="rule-scope" value={scopeLabel} onChange={(e) => setScopeLabel(e.target.value)} />
            </Field>
          </div>
          <Field label="Biên tối thiểu (%)" htmlFor="rule-margin">
            <Input id="rule-margin" type="number" min={0} max={90} step={0.5} value={minMarginPct} onChange={(e) => setMinMarginPct(e.target.value)} />
          </Field>
          <Field label="Δ giá tối đa (%)" htmlFor="rule-delta">
            <Input id="rule-delta" type="number" min={1} max={100} step={1} value={maxChangePct} onChange={(e) => setMaxChangePct(e.target.value)} />
          </Field>
          <Field label="Trạng thái" htmlFor="rule-status">
            <Select id="rule-status" value={statusVal} onChange={(e) => setStatusVal(e.target.value as RuleStatus)}>
              <option value="ACTIVE">Đang áp dụng</option>
              <option value="DRAFT">Nháp</option>
              <option value="PAUSED">Tạm dừng</option>
              <option value="ARCHIVED">Lưu trữ</option>
            </Select>
          </Field>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={approvalRequired}
                onChange={(e) => setApprovalRequired(e.target.checked)}
                className="size-4 rounded border-border accent-[var(--color-primary)]"
              />
              Bắt buộc duyệt Manager
            </label>
          </div>
          {formErr ? <p className="sm:col-span-2 text-xs text-danger" role="alert">{formErr}</p> : null}
        </div>
      </Modal>
    </>
  );
}
