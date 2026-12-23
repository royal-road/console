import type { FC, KeyboardEvent } from 'react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, TextInputGroup, TextInputGroupMain } from '@patternfly/react-core';
import { RhUiCloseIcon, RhUiHistoryIcon, RhUiSearchIcon } from '@patternfly/react-icons';
import { useTranslation } from 'react-i18next';
import useActivePerspective from '@console/dynamic-plugin-sdk/src/perspective/useActivePerspective';
import { getAPIVersionForModel } from '@console/dynamic-plugin-sdk/src/utils/k8s/k8s-ref';
import { useActiveNamespace } from '@console/shared/src/hooks/useActiveNamespace';
import { usePerspectives } from '@console/shared/src/hooks/usePerspectives';
import { COMMAND_GROUPS } from './command-groups';
import { CommandPaletteOption, scopeIcons } from './CommandPaletteOption';
import { searchCommands } from './search-commands';
import type { CommandPaletteCommand, CommandPaletteScope } from './types';
import { useCommandPaletteCommands } from './useCommandPaletteCommands';
import { useRunCommand } from './useRunCommand';
import './CommandPaletteModal.scss';

const INPUT_ID = 'co-command-palette-input';
const scopes: CommandPaletteScope[] = ['all', ...COMMAND_GROUPS.map((group) => group.type)];

export const CommandPaletteModal: FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation('console-app');
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [activePerspective] = useActivePerspective();
  const [activeNamespace] = useActiveNamespace();
  const perspectives = usePerspectives();
  const [scope, setScope] = useState<CommandPaletteScope>('all');
  const { commands, recentCommands, isProjects } = useCommandPaletteCommands(perspectives, scope);
  const runCommand = useRunCommand();
  const [query, setQuery] = useState('');
  const [filterFocused, setFilterFocused] = useState(false);
  const [selected, setSelected] = useState<string>();

  const groups = useMemo(
    () => searchCommands(commands, query, activePerspective, recentCommands, scope),
    [commands, query, activePerspective, recentCommands, scope],
  );

  const options = useMemo(() => groups.flatMap((group) => group.commands), [groups]);
  const index = Math.max(
    0,
    options.findIndex((option) => option.id === selected),
  );
  const active = options[index];
  const optionId = (command: CommandPaletteCommand) => `${id}-option-${command.id}`;
  const activeId = active ? optionId(active) : undefined;
  const listId = `${id}-list`;
  const titles = new Map(
    COMMAND_GROUPS.map(({ type, getTitle }) => [type, getTitle(t, isProjects)]),
  );
  const scopeLabels = {
    all: t('All'),
    page: titles.get('page'),
    resource: t('Resources'),
    namespace: titles.get('namespace'),
  };
  const placeholders = {
    all: t('Search the console'),
    page: t('Search pages'),
    resource: t('Search resource types'),
    namespace: isProjects ? t('Search projects') : t('Search namespaces'),
  };

  useLayoutEffect(() => {
    if (selected && activeId) {
      document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
    } else if (list.current) {
      list.current.scrollTop = 0;
    }
  }, [activeId, selected, query, scope]);

  const updateQuery = (value: string) => {
    setQuery(value);
    setSelected(undefined);
  };

  const clear = () => {
    updateQuery('');
    input.current?.focus();
  };

  const chooseScope = (value: CommandPaletteScope) => {
    setScope(value);
    setSelected(undefined);
  };

  const run = (command: CommandPaletteCommand) => {
    runCommand(command);
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!active || event.nativeEvent.isComposing) {
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setSelected(options[(index + delta + options.length) % options.length].id);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(active);
    }
  };

  const detailsFor = (command: CommandPaletteCommand, recent: boolean): string[] => {
    switch (command.type) {
      case 'namespace':
        if (command.namespace === activeNamespace) {
          return [isProjects ? t('Current project') : t('Current namespace')];
        }
        return recent ? [isProjects ? t('Project') : t('Namespace')] : [];

      case 'resource':
        return [recent && t('Resource type'), getAPIVersionForModel(command.model)].filter(
          (detail): detail is string => !!detail,
        );

      case 'page': {
        const perspective = perspectives.find((item) => item.properties.id === command.perspective);
        const destination =
          command.perspective !== activePerspective && perspective
            ? t('{{perspective}} perspective', { perspective: perspective.properties.name })
            : undefined;
        return [recent && t('Page'), command.section, destination].filter(
          (detail): detail is string => !!detail,
        );
      }

      default:
        return [];
    }
  };

  const action = active?.type === 'namespace' ? t('Switch') : t('Open');

  return (
    <Modal
      isOpen
      aria-label={t('Search')}
      elementToFocus={`#${INPUT_ID}`}
      className="co-command-palette"
      backdropClassName="co-command-palette-backdrop"
      position="top"
      width="42rem"
      onEscapePress={(event) => {
        if (!event.isComposing) {
          onClose();
        }
      }}
    >
      <div className="co-command-palette__header">
        <TextInputGroup isPlain className="co-command-palette__input">
          <TextInputGroupMain
            ref={input}
            inputId={INPUT_ID}
            value={query}
            onChange={(_event, value) => updateQuery(value)}
            placeholder={placeholders[scope]}
            aria-label={
              scope !== 'all'
                ? placeholders[scope]
                : isProjects
                  ? t('Search pages, resource types, and projects')
                  : t('Search pages, resource types, and namespaces')
            }
            icon={<RhUiSearchIcon />}
            role="combobox"
            isExpanded={!!active}
            aria-controls={active ? listId : undefined}
            aria-activedescendant={activeId}
            inputProps={{
              onKeyDown,
              'aria-autocomplete': 'list',
              autoComplete: 'off',
              spellCheck: false,
              enterKeyHint: 'go',
            }}
          />
        </TextInputGroup>
        <div
          className="co-command-palette__scopes"
          role="radiogroup"
          aria-label={t('Search scope')}
          onFocus={() => setFilterFocused(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setFilterFocused(false);
            }
          }}
        >
          {scopes.map((value) => {
            const Icon = scopeIcons[value];

            return (
              <label key={value} className="co-command-palette__scope">
                <input
                  className="co-command-palette__radio"
                  type="radio"
                  name={`${id}-scope`}
                  value={value}
                  checked={value === scope}
                  tabIndex={value === scope ? 0 : -1}
                  onChange={() => chooseScope(value)}
                  onClick={(event) => {
                    // Arrow keys also fire click. Keep focus on the group for keyboard navigation.
                    if (event.detail > 0) {
                      input.current?.focus();
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      input.current?.focus();
                    }
                  }}
                />
                <span className="co-command-palette__scope-icon" aria-hidden="true">
                  <Icon />
                </span>
                {scopeLabels[value]}
              </label>
            );
          })}
        </div>
        <div className="co-command-palette__controls">
          {query && (active || scope !== 'all') && (
            <Button variant="link" size="sm" tabIndex={0} onClick={clear}>
              {t('Clear')}
            </Button>
          )}
          <button
            type="button"
            tabIndex={0}
            className="co-command-palette__close"
            aria-label={t('Close')}
            onClick={onClose}
          >
            <kbd className="co-command-palette__key">{t('Esc')}</kbd>
            <span className="co-command-palette__close-icon">
              <RhUiCloseIcon />
            </span>
          </button>
        </div>
      </div>
      <span className="pf-v6-u-screen-reader" role="status">
        {active ? t('{{count}} result', { count: options.length }) : t('No results found')}
      </span>
      {active ? (
        <div
          ref={list}
          className="co-command-palette__results"
          role="listbox"
          aria-label={t('Search results')}
          id={listId}
        >
          {groups.map((group) => {
            const recent = group.type === 'recent';
            const label = group.type === 'recent' ? t('Recently visited') : titles.get(group.type);

            return (
              <div key={group.type} role="group" aria-label={label}>
                <div className="co-command-palette__heading" aria-hidden="true">
                  {recent && <RhUiHistoryIcon />}
                  {label}
                </div>
                {group.commands.map((command) => (
                  <CommandPaletteOption
                    key={command.id}
                    command={command}
                    id={optionId(command)}
                    active={command === active}
                    details={detailsFor(command, recent)}
                    onRun={() => run(command)}
                  />
                ))}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="co-command-palette__empty">
          <span className="co-command-palette__empty-icon" aria-hidden="true">
            <RhUiSearchIcon />
          </span>
          <h2 className="co-command-palette__empty-title">{t('No results found')}</h2>
          <p className="co-command-palette__suggestion">
            {scope !== 'all'
              ? t('Try a different search.')
              : isProjects
                ? t('Try a page, a resource short name like “svc”, or a project.')
                : t('Try a page, a resource short name like “svc”, or a namespace.')}
          </p>
          {scope !== 'all' ? (
            <Button
              variant="secondary"
              size="sm"
              tabIndex={0}
              onClick={() => {
                chooseScope('all');
                input.current?.focus();
              }}
            >
              {t('Search all')}
            </Button>
          ) : (
            query && (
              <Button variant="secondary" size="sm" tabIndex={0} onClick={clear}>
                {t('Clear search')}
              </Button>
            )
          )}
        </div>
      )}
      {(active || filterFocused) && (
        <div className="co-command-palette__footer">
          {filterFocused ? (
            <span className="co-command-palette__hint">
              <kbd className="co-command-palette__key">&larr;</kbd>
              <kbd className="co-command-palette__key">&rarr;</kbd>
              {t('Filter')}
            </span>
          ) : (
            <>
              <span className="co-command-palette__hint">
                <kbd className="co-command-palette__key">&uarr;</kbd>
                <kbd className="co-command-palette__key">&darr;</kbd>
                {t('Navigate')}
              </span>
              <span className="co-command-palette__hint">
                <kbd className="co-command-palette__key">{t('Tab')}</kbd>
                {t('Filter')}
              </span>
            </>
          )}
          <span className="co-command-palette__hint co-command-palette__hint--action">
            {filterFocused ? t('Search') : action}
            <kbd className="co-command-palette__key">{t('Enter')}</kbd>
          </span>
        </div>
      )}
    </Modal>
  );
};
