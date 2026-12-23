import { useEffect, useMemo } from 'react';
import { useLocation } from 'react-router';
import {
  getImpersonate,
  getUser,
} from '@console/dynamic-plugin-sdk/src/app/core/reducers/coreSelectors';
import { isHrefNavItem } from '@console/dynamic-plugin-sdk/src/extensions/navigation';
import useActivePerspective from '@console/dynamic-plugin-sdk/src/perspective/useActivePerspective';
import { isGroupVersionKind } from '@console/internal/module/k8s/for-ref';
import { referenceForExtensionModel } from '@console/internal/module/k8s/k8s';
import { modelForLegacyPlural } from '@console/internal/module/k8s/k8s-models';
import { useActiveNamespace } from '@console/shared/src/hooks/useActiveNamespace';
import { useConsoleSelector } from '@console/shared/src/hooks/useConsoleSelector';
import { useNavExtensionsForPerspective } from '../nav/useNavExtensionForPerspective';
import { navItemHrefIsActive, stripScopeFromPath } from '../nav/utils';
import { namespaceCommandId, pageCommandId, resourceCommandId } from './command-ids';
import type { CommandPaletteCommand } from './types';

const MAX_RECENT_COMMANDS = 5;
// The current page and namespace are recorded, but are not useful return destinations.
const HISTORY_SIZE = MAX_RECENT_COMMANDS + 2;

const useHistoryKey = () => {
  const user = useConsoleSelector(getUser);
  const impersonate = useConsoleSelector(getImpersonate);
  const groups = impersonate?.groups ? [...new Set(impersonate.groups)].sort() : [];
  const scope = [
    window.SERVER_FLAGS.basePath,
    user?.uid || user?.username,
    impersonate?.kind,
    impersonate?.name,
    ...groups,
  ];
  return `console.commandPalette.recent:${JSON.stringify(scope)}`;
};

export const readSessionItem = (key: string): string | null => {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
};

const readHistory = (key: string): string[] => {
  try {
    const ids: unknown = JSON.parse(readSessionItem(key) ?? '[]');
    return Array.isArray(ids)
      ? ids.slice(0, HISTORY_SIZE).filter((id) => typeof id === 'string')
      : [];
  } catch {
    return [];
  }
};

const recordVisit = (key: string, id: string) => {
  const ids = readHistory(key);
  if (ids[0] === id) {
    return;
  }

  const recent = [id, ...ids.filter((previous) => previous !== id)].slice(0, HISTORY_SIZE);
  try {
    sessionStorage.setItem(key, JSON.stringify(recent));
  } catch {
    // Browsing and searching still work when the tab cannot save history.
  }
};

const referenceForResource = (resource: string) => {
  if (isGroupVersionKind(resource)) {
    return resource;
  }

  // The console also accepts legacy plural paths such as /k8s/cluster/nodes.
  const model = modelForLegacyPlural(resource);
  if (model) {
    const { apiGroup: group, apiVersion: version, kind } = model;
    return referenceForExtensionModel({ group, version, kind });
  }
  return undefined;
};

const resourceForPath = (path: string) => {
  if (!path.startsWith('/k8s/')) {
    return undefined;
  }

  const [resource, detail] = stripScopeFromPath(path).split('/');
  // The /events route opens the event stream, not the core~v1~Event list.
  if (resource === 'events' && !detail) {
    return undefined;
  }

  const reference = referenceForResource(resource);
  if (!reference) {
    return undefined;
  }

  // Record only the type. Preserve the scope when comparing lists, and offer the list from details.
  return {
    id: resourceCommandId(reference),
    listPath: detail ? undefined : path.replace(/[^/]+\/?$/, reference),
  };
};

export const useTrackCommandVisits = (): void => {
  const key = useHistoryKey();
  const { pathname } = useLocation();
  const [perspective] = useActivePerspective();
  const nav = useNavExtensionsForPerspective(perspective);
  const [namespace] = useActiveNamespace();

  const destination = useMemo(() => {
    const page = nav.find(
      (item) =>
        isHrefNavItem(item) &&
        navItemHrefIsActive(pathname, item.properties.href, item.properties.startsWith),
    );
    if (page) {
      return pageCommandId(page);
    }
    return resourceForPath(pathname)?.id;
  }, [nav, pathname]);

  useEffect(() => {
    if (destination) {
      recordVisit(key, destination);
    }
  }, [key, destination]);

  useEffect(() => {
    if (namespace) {
      recordVisit(key, namespaceCommandId(namespace));
    }
  }, [key, namespace]);
};

export const useRecentCommands = (
  commands: CommandPaletteCommand[],
  activeNamespace: string,
): CommandPaletteCommand[] => {
  const key = useHistoryKey();
  const ids = useMemo(() => readHistory(key), [key]);
  const { pathname } = useLocation();

  return useMemo(() => {
    const byId = new Map<string, CommandPaletteCommand>();
    commands.forEach((command) => {
      byId.set(command.id, command);
      // Sidebar resource pages replace their generic commands in the active perspective.
      if (command.type === 'page' && command.navModel) {
        const id = resourceForPath(command.href)?.id;
        if (id && !byId.has(id)) {
          byId.set(id, command);
        }
      }
    });

    const currentList = resourceForPath(pathname)?.listPath;
    const recent = new Set(ids.map((id) => byId.get(id)).filter(Boolean));
    return [...recent]
      .filter((command) =>
        command.type === 'namespace'
          ? command.namespace !== activeNamespace
          : command.href !== pathname && command.href !== currentList,
      )
      .slice(0, MAX_RECENT_COMMANDS);
  }, [commands, ids, activeNamespace, pathname]);
};
