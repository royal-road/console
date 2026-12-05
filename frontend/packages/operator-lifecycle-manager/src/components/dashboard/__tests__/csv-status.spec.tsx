import { screen } from '@testing-library/react';
import { renderWithProviders } from '@console/shared/src/test-utils/unit-test-utils';
import type { ClusterServiceVersionKind } from '../../../types';
import ClusterServiceVersionRow from '../csv-status';

const csv = (namespace: string, reason: string) =>
  ({
    apiVersion: 'operators.coreos.com/v1alpha1',
    kind: 'ClusterServiceVersion',
    metadata: { name: 'quay-operator.v3.18.3', namespace },
    spec: { displayName: 'Quay' },
    status: { reason },
  }) as ClusterServiceVersionKind;

const status = (operators: ClusterServiceVersionKind[]) => ({
  status: { title: 'Upgrade available', icon: null, priority: 4, health: 'UPGRADABLE' as const },
  operators,
});

describe('ClusterServiceVersionRow', () => {
  it('counts an all-namespaces operator once, not each copied CSV', () => {
    const copies = ['a', 'b', 'c'].map((ns) => csv(ns, 'Copied'));
    renderWithProviders(
      <ClusterServiceVersionRow
        operatorStatus={status([csv('quay', 'InstallSucceeded'), ...copies])}
      />,
    );

    expect(screen.getByText('Upgrade available')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Quay' })).toHaveAttribute(
      'href',
      '/k8s/ns/quay/operators.coreos.com~v1alpha1~ClusterServiceVersion/quay-operator.v3.18.3',
    );
  });

  it('counts separate installations', () => {
    renderWithProviders(
      <ClusterServiceVersionRow
        operatorStatus={status([csv('a', 'InstallSucceeded'), csv('b', 'InstallSucceeded')])}
      />,
    );

    expect(screen.getByText('Upgrade available (2 installations)')).toBeVisible();
  });
});
