import type { FC } from 'react';
import type { NodeKind } from '@console/internal/module/k8s';
import { Timestamp } from '@console/shared/src/components/datetime/Timestamp';
import { getNodeUptime } from '@console/shared/src/selectors/node';

type NodeUptimeProps = {
  obj: NodeKind;
};

// A duration ("36 days") with the Ready time in the tooltip, matching the node hardware and
// External nodes tabs; a bare date reads as "when", not "how long".
const NodeUptime: FC<NodeUptimeProps> = ({ obj }) => (
  <Timestamp timestamp={getNodeUptime(obj)} omitSuffix />
);

export default NodeUptime;
