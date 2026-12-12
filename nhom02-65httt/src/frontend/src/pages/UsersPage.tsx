import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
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
import { createUser, listUsers, updateUser } from '@/mocks/api';
import { ROLE_LABELS } from '@/lib/rbac';
import { dateOnly, dateTime } from '@/lib/format';
import type { Role, User } from '@/types/domain';

export function UsersPage() {
  const { has } = useAuth();
  const canManage = has('user.manage');
  const { data, loading, error, reload } = useAsync(() => listUsers(), []);

  const [modalUser, setModalUser] = useState<'new' | User | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('VIEWER');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function openNew() {
    setErr(null);
    setFullName('');
    setEmail('');
    setPassword('');
    setRole('PRICING_ANALYST');
    setIsActive(true);
    setModalUser('new');
  }

  function openEdit(u: User) {
    setErr(null);
    setFullName(u.fullName);
    setEmail(u.email);
    setRole(u.role);
    setIsActive(u.isActive);
    setModalUser(u);
  }

  async function onSaveUser() {
    if (!fullName.trim() || (modalUser === 'new' && (!email.trim() || password.length < 6))) {
      setErr('Vui lòng nhập họ tên, email và mật khẩu tối thiểu 6 ký tự.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      if (modalUser === 'new') {
        await createUser({
          email: email.trim(),
          fullName: fullName.trim(),
          password,
          role,
        });
      } else if (modalUser) {
        await updateUser(modalUser.id, {
          fullName: fullName.trim(),
          role,
          isActive,
        });
      }
      setModalUser(null);
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không lưu được thông tin tài khoản.');
    } finally {
      setSaving(false);
    }
  }

  const columns: Column<User>[] = [
    {
      key: 'name',
      header: 'Người dùng',
      sortable: true,
      sortValue: (u) => u.fullName,
      render: (u) => (
        <div>
          <p className="font-medium text-ink">{u.fullName}</p>
          <p className="text-xs text-muted">{u.email}</p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Vai trò',
      render: (u) => <StatusPill tone="neutral">{ROLE_LABELS[u.role]}</StatusPill>,
    },
    {
      key: 'status',
      header: 'Trạng thái',
      render: (u) =>
        u.isActive ? <StatusPill tone="success">Hoạt động</StatusPill> : <StatusPill tone="danger">Vô hiệu</StatusPill>,
    },
    {
      key: 'createdAt',
      header: 'Tạo tài khoản',
      align: 'right',
      render: (u) => <span className="tnum text-muted">{dateOnly(u.createdAt)}</span>,
    },
    {
      key: 'lastLogin',
      header: 'Đăng nhập gần nhất',
      align: 'right',
      render: (u) => <span className="tnum text-muted">{dateTime(u.lastLoginAt)}</span>,
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right' as const,
            render: (u: User) => (
              <Button variant="ghost" size="sm" onClick={() => openEdit(u)}>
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
        title="Người dùng & vai trò"
        description="Quản lý tài khoản nội bộ theo 5 vai trò RBAC. Quyền thực thi được kiểm tra ở backend và ghi audit log."
        actions={
          <>
            <DemoBadge />
            {canManage ? (
              <Button variant="primary" size="sm" onClick={openNew}>
                <Plus className="size-4" aria-hidden="true" />
                Tạo người dùng
              </Button>
            ) : null}
          </>
        }
      />
      <Card>
        {loading ? (
          <LoadingState />
        ) : error || !data ? (
          <ErrorState message={error ?? 'Không tải được người dùng.'} onRetry={reload} />
        ) : (
          <DataTable
            columns={columns}
            rows={data}
            rowKey={(u) => u.id}
            caption="Danh sách người dùng"
            emptyMessage="Chưa có người dùng."
          />
        )}
      </Card>

      <Modal
        open={modalUser !== null}
        title={modalUser === 'new' ? 'Tạo người dùng mới' : `Chỉnh sửa · ${modalUser?.email ?? ''}`}
        onClose={() => setModalUser(null)}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setModalUser(null)}>
              Huỷ
            </Button>
            <Button variant="primary" size="sm" onClick={onSaveUser} disabled={saving}>
              {saving ? 'Đang lưu…' : 'Lưu tài khoản'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Họ và tên *" htmlFor="user-fullname">
            <Input id="user-fullname" value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </Field>
          {modalUser === 'new' ? (
            <>
              <Field label="Email *" htmlFor="user-email">
                <Input id="user-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Mật khẩu *" htmlFor="user-pw">
                <Input id="user-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            </>
          ) : null}
          <Field label="Vai trò" htmlFor="user-role">
            <Select id="user-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {Object.entries(ROLE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </Select>
          </Field>
          {modalUser !== 'new' ? (
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="size-4 rounded border-border accent-[var(--color-primary)]"
              />
              Tài khoản đang hoạt động
            </label>
          ) : null}
          {err ? <p className="text-xs text-danger" role="alert">{err}</p> : null}
        </div>
      </Modal>
    </>
  );
}