import type { NavExtension } from '@console/dynamic-plugin-sdk/src/extensions/navigation';
import type { LoadedExtension } from '@console/dynamic-plugin-sdk/src/types';

// Extension UIDs change on reload. Navigation IDs are stable within a perspective.
export const pageCommandId = ({ pluginName, properties }: LoadedExtension<NavExtension>) =>
  `page:${pluginName}:${properties.perspective ?? ''}:${properties.id}`;

export const resourceCommandId = (reference: string) => `resource:${reference}`;

export const namespaceCommandId = (namespace: string) => `namespace:${namespace}`;
