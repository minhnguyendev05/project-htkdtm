import { describe, expect, it } from 'vitest';
import {
  connectionStatus,
  dataQuality,
  executionStatus,
  mappingSyncStatus,
  recommendationStatus,
  ruleStatus,
  ruleTypeLabel,
} from '@/lib/status';

describe('status label and tone mappers', () => {
  it('maps recommendation and execution statuses', () => {
    expect(recommendationStatus('PENDING_APPROVAL')).toEqual({
      label: 'Chờ duyệt',
      tone: 'warning',
    });
    expect(recommendationStatus('EXECUTED')).toEqual({
      label: 'Đã thực thi',
      tone: 'success',
    });
    expect(executionStatus('SUCCEEDED').tone).toBe('success');
    expect(executionStatus('FAILED').tone).toBe('danger');
  });

  it('maps rule, connection, quality, and sync statuses', () => {
    expect(ruleStatus('ACTIVE').label).toBe('Đang hoạt động');
    expect(connectionStatus('CONNECTED').tone).toBe('success');
    expect(dataQuality('HIGH')).toEqual({ label: 'Cao', tone: 'success' });
    expect(mappingSyncStatus('NOT_MAPPED').label).toBe('Chưa map');
    expect(ruleTypeLabel('MARGIN_GUARD')).toBe('Bảo vệ biên');
  });
});
