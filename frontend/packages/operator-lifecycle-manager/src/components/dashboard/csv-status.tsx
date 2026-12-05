import type { FC } from 'react';
import { pluralize } from '@patternfly/react-core';
import { Link } from 'react-router';
import type { OperatorRowProps } from '@console/dynamic-plugin-sdk';
import {
  resourcePathFromModel,
  resourcePath,
} from '@console/internal/components/utils/resource-link';
import { referenceForModel } from '@console/internal/module/k8s';
import Status from '@console/shared/src/components/dashboard/status-card/StatusPopup';
import { ClusterServiceVersionModel } from '../../models';
import type { ClusterServiceVersionKind } from '../../types';
import { CSVConditionReason } from '../../types';

import './csv-status.scss';

const ClusterServiceVersionRow: FC<OperatorRowProps<ClusterServiceVersionKind>> = ({
  operatorStatus,
}) => {
  // Royal Road: OLM copies an all-namespaces operator's CSV into every namespace
  // (status.reason "Copied"). Count installations, not copies: "Quay: 101 projects upgrade
  // available" meant one operator with an upgrade available.
  const installs = operatorStatus.operators.filter(
    (csv) => csv.status?.reason !== CSVConditionReason.CSVReasonCopied,
  );
  const shown = installs.length > 0 ? installs : operatorStatus.operators;
  const { name, namespace } = shown[0].metadata;
  const { displayName } = shown[0].spec;
  const to =
    shown.length > 1
      ? `${resourcePathFromModel(ClusterServiceVersionModel)}?name=${name}`
      : resourcePath(referenceForModel(ClusterServiceVersionModel), name, namespace);
  const value =
    shown.length > 1
      ? `${operatorStatus.status.title} (${pluralize(shown.length, 'installation')})`
      : operatorStatus.status.title;
  return (
    <Status value={value} icon={operatorStatus.status.icon}>
      <Link className="csv-operator-status__title" to={to}>
        {displayName || name}
      </Link>
    </Status>
  );
};

export default ClusterServiceVersionRow;
