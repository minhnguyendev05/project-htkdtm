import { useState } from 'react';
import { Mail, Pencil, Phone, Plus } from 'lucide-react';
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
  Select,
  StatusPill,
} from '@/components/ui/primitives';
import { Modal } from '@/components/ui/Modal';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { useAsync } from '@/hooks/useAsync';
import { createSupplier, listSuppliers, updateSupplier } from '@/mocks/api';
import { dateOnly } from '@/lib/format';
import type { Supplier } from '@/types/domain';

export function SuppliersPage() {
  const { has } = useAuth();
  const canWrite = has('product.write');
  const { data, loading, error, reload } = useAsync(() => listSuppliers(), []);
  const [modalSup, setModalSup] = useState<'new' | Supplier | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [leadDays, setLeadDays] = useState('3');
  const [status, setStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function openNew() {
    setErr(null);
    setCode('');
    setName('');
    setContact('');
    setEmail('');
    setPhone('');
    setLeadDays('3');
    setStatus('ACTIVE');
    setModalSup('new');
  }

  function openEdit(s: Supplier) {
    setErr(null);
    setCode(s.supplierCode);
    setName(s.name);
    setContact(s.contactName ?? '');
    setEmail(s.email ?? '');
    setPhone(s.phone ?? '');
    setLeadDays(String(s.leadTimeDays ?? 3));
    setStatus(s.status);
    setModalSup(s);
  }

  async function onSave() {
    if (!name.trim() || (modalSup === 'new' && !code.trim())) {
      setErr('Mã và tên nhà cung cấp là bắt buộc.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      if (modalSup === 'new') {
        await createSupplier({
          supplierCode: code.trim().toUpperCase(),
          name: name.trim(),
          contactName: contact.trim() || null,
          email: email.trim() || null,
          phone: phone.trim() || null,
          leadTimeDays: Number(leadDays) || 3,
          status,
        });
      } else if (modalSup) {
        await updateSupplier(modalSup.id, {
          name: name.trim(),
          contactName: contact.trim() || null,
          email: email.trim() || null,
          phone: phone.trim() || null,
          leadTimeDays: Number(leadDays) || 3,
          status,
        });
      }
      setModalSup(null);
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không lưu được nhà cung cấp.');
    } finally {
      setSaving(false);
    }
  }

  const columns: Column<Supplier>[] = [
    {
      key: 'name',
      header: 'Nhà cung cấp',
      sortable: true,
      sortValue: (s) => s.name,
      render: (s) => (
        <div>
          <p className="font-medium text-ink">{s.name}</p>
          <p className="font-mono text-xs text-muted">{s.supplierCode}</p>
        </div>
      ),
    },
    {
      key: 'contact',
      header: 'Liên hệ',
      render: (s) => (
        <div className="space-y-0.5 text-xs text-muted">
          {s.contactName ? <p className="text-ink">{s.contactName}</p> : null}
          {s.email ? (
            <p className="flex items-center gap-1">
              <Mail className="size-3" aria-hidden="true" /> {s.email}
            </p>
          ) : null}
          {s.phone ? (
            <p className="flex items-center gap-1">
              <Phone className="size-3" aria-hidden="true" /> {s.phone}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'skuCount',
      header: 'Số SKU',
      align: 'right',
      sortable: true,
      sortValue: (s) => s.skuCount,
      render: (s) => <span className="tnum">{s.skuCount}</span>,
    },
    {
      key: 'quoted',
      header: 'Báo giá gần nhất',
      align: 'right',
      sortable: true,
      sortValue: (s) => s.lastQuotedAt ?? '',
      render: (s) => <span className="tnum text-muted">{dateOnly(s.lastQuotedAt)}</span>,
    },
    {
      key: 'status',
      header: 'Trạng thái',
      render: (s) =>
        s.status === 'ACTIVE' ? (
          <StatusPill tone="success">Đang hợp tác</StatusPill>
        ) : (
          <StatusPill tone="neutral">Ngừng</StatusPill>
        ),
    },
    ...(canWrite
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right' as const,
            render: (s: Supplier) => (
              <Button variant="ghost" size="sm" onClick={() => openEdit(s)}>
                <Pencil className="size-3.5" aria-hidden="true" /> Sửa
              </Button>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Nhà cung cấp"
        description="Thông tin doanh nghiệp, số SKU cung cấp và lần báo giá gần nhất."
        actions={
          <>
            <DemoBadge />
            {canWrite ? (
              <Button variant="primary" size="sm" onClick={openNew}>
                <Plus className="size-4" aria-hidden="true" />
                Thêm nhà cung cấp
              </Button>
            ) : null}
          </>
        }
      />
      <Card>
        {loading ? (
          <LoadingState />
        ) : error || !data ? (
          <ErrorState message={error ?? 'Không tải được nhà cung cấp.'} onRetry={reload} />
        ) : (
          <DataTable
            columns={columns}
            rows={data}
            rowKey={(s) => s.id}
            caption="Danh sách nhà cung cấp"
            emptyMessage="Chưa có nhà cung cấp."
          />
        )}
      </Card>

      <Modal
        open={modalSup !== null}
        title={modalSup === 'new' ? 'Thêm nhà cung cấp' : `Sửa ${modalSup?.name ?? ''}`}
        onClose={() => setModalSup(null)}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setModalSup(null)}>
              Huỷ
            </Button>
            <Button variant="primary" size="sm" onClick={onSave} disabled={saving}>
              {saving ? 'Đang lưu…' : 'Lưu'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Mã NCC *" htmlFor="sup-code">
            <Input
              id="sup-code"
              value={code}
              disabled={modalSup !== 'new'}
              onChange={(e) => setCode(e.target.value)}
              placeholder="NCC-LOGITECH-VN"
            />
          </Field>
          <Field label="Lead time (ngày)" htmlFor="sup-lead">
            <Input id="sup-lead" type="number" min={0} value={leadDays} onChange={(e) => setLeadDays(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Tên nhà cung cấp *" htmlFor="sup-name">
              <Input id="sup-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
          <Field label="Người liên hệ" htmlFor="sup-contact">
            <Input id="sup-contact" value={contact} onChange={(e) => setContact(e.target.value)} />
          </Field>
          <Field label="Điện thoại" htmlFor="sup-phone">
            <Input id="sup-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="Email" htmlFor="sup-email">
            <Input id="sup-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Trạng thái" htmlFor="sup-status">
            <Select id="sup-status" value={status} onChange={(e) => setStatus(e.target.value as 'ACTIVE' | 'INACTIVE')}>
              <option value="ACTIVE">Đang hợp tác</option>
              <option value="INACTIVE">Ngừng</option>
            </Select>
          </Field>
          {err ? <p className="sm:col-span-2 text-xs text-danger" role="alert">{err}</p> : null}
        </div>
      </Modal>
    </>
  );
}