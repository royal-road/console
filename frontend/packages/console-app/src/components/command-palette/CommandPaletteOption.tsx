import type { FC } from 'react';
import { Fragment } from 'react';
import {
  RhUiArrowRightIcon,
  RhUiContainerIcon,
  RhUiFolderIcon,
  RhUiSwapRightLeftIcon,
  RhUiThumbnailViewLargeIcon,
  RhUiWindowIcon,
} from '@patternfly/react-icons';
import { getModelAbbreviation } from './resource-commands';
import type { CommandMatch, CommandPaletteResult } from './types';

export const scopeIcons = {
  all: RhUiThumbnailViewLargeIcon,
  page: RhUiWindowIcon,
  resource: RhUiContainerIcon,
  namespace: RhUiFolderIcon,
};

const Highlight: FC<{ text: string; match?: CommandMatch }> = ({ text, match }) => {
  const start = match ? text.indexOf(match.text) : -1;

  if (!match || start < 0) {
    return <>{text}</>;
  }

  return (
    <>
      {text.slice(0, start)}
      {match.ranges.map(([from, to], index) => (
        <Fragment key={from}>
          {match.text.slice(index ? match.ranges[index - 1][1] : 0, from)}
          <mark className="co-command-palette__match">{match.text.slice(from, to)}</mark>
        </Fragment>
      ))}
      {text.slice(start + (match.ranges[match.ranges.length - 1]?.[1] ?? 0))}
    </>
  );
};

type CommandPaletteOptionProps = {
  id: string;
  command: CommandPaletteResult;
  details: string[];
  active: boolean;
  onRun: () => void;
};

export const CommandPaletteOption: FC<CommandPaletteOptionProps> = ({
  id,
  command,
  details,
  active,
  onRun,
}) => {
  const { title, match, type } = command;
  const Icon = scopeIcons[type];
  const abbreviation =
    command.type === 'resource' ? getModelAbbreviation(command.model) : undefined;
  const extraTerm =
    match &&
    match.text !== title &&
    match.text !== abbreviation &&
    !details.some((detail) => detail.includes(match.text));
  const Action = type === 'namespace' ? RhUiSwapRightLeftIcon : RhUiArrowRightIcon;

  return (
    <button
      type="button"
      id={id}
      role="option"
      tabIndex={-1}
      aria-selected={active}
      aria-label={[title, abbreviation, extraTerm && match.text, ...details]
        .filter(Boolean)
        .join(', ')}
      className="co-command-palette__option"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onRun}
    >
      <span
        className={`co-command-palette__icon co-command-palette__icon--${type}`}
        aria-hidden="true"
      >
        {abbreviation ? (
          <Highlight text={abbreviation} match={match?.text === abbreviation ? match : undefined} />
        ) : (
          <Icon />
        )}
      </span>
      <span className="co-command-palette__description">
        <span className="co-command-palette__title">
          <Highlight text={title} match={match?.text === title ? match : undefined} />
          {extraTerm && (
            <span className="co-command-palette__term">
              <Highlight text={match.text} match={match} />
            </span>
          )}
        </span>
        {details.length > 0 && (
          <span className="co-command-palette__details">
            {details.map((detail, index) => (
              <Fragment key={detail}>
                {index > 0 && <span className="co-command-palette__separator">&middot;</span>}
                <Highlight text={detail} match={match?.text !== title ? match : undefined} />
              </Fragment>
            ))}
          </span>
        )}
      </span>
      {active && (
        <span aria-hidden="true" className="co-command-palette__action">
          <Action />
        </span>
      )}
    </button>
  );
};
