// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { STATUS_DESCRIPTIONS, StatusBadge } from './StatusBadge';

describe('StatusBadge', () => {
  it('uses explicit, readable status labels', () => {
    const { container } = render(<StatusBadge status="working" large />);
    expect(screen.getByText('Working')).toBeDefined();
    expect(container.querySelector('.status-badge.working.large')).toBeTruthy();
  });

  it('distinguishes blocked input from ordinary idle state', () => {
    render(<StatusBadge status="blocked" />);
    expect(screen.getByText('Input required')).toBeDefined();
    expect(STATUS_DESCRIPTIONS.blocked).toContain('Review');
  });
});
