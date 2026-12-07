import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from './Dialog';
import {
  BACKUP_MAX_BYTES,
  parseBackup,
  planBackupImport,
  planTextImport,
  writeBackupImages,
  type ImportCounts,
  type TextTarget,
} from '../lib/importExport';
import { detectOptions, parseText, TEXT_MAX_BYTES, type CardSep, type TermSep, type UnreadableReason } from '../lib/textImport';
import { clozeAllRevealed, plainText } from '../lib/markup';
import { deckPath } from '../lib/deckStats';
import { plural, todayKey } from '../lib/dates';
import { importData, useData } from '../lib/store';
import { showToast } from '../lib/toast';
import { ding } from '../lib/sound';
import type { Id, StudyPlan } from '../lib/types';
import './ImportDialog.css';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Opened from a deck page: text imports go into this deck. */
  deckId?: Id;
}

export function ImportDialog({ open, onClose, deckId }: Props) {
  return (
    <Dialog open={open} onClose={onClose} title="Import cards">
      {/* A fresh form each time it opens. */}
      {open && <ImportForm onClose={onClose} deckId={deckId} />}
    </Dialog>
  );
}

const NEW_DECK = '__new';
const PREVIEW_ROWS = 20;
const NAME_MAX = 80;

const REASON: Record<UnreadableReason, string> = {
  'empty-front': 'no question',
  'empty-back': 'no answer',
  'too-long': 'too long',
  'too-many': 'over the 10,000 card limit',
};

type SepKind = 'tab' | 'comma' | 'semicolon' | 'newline' | 'blankline' | 'custom';
const kindOf = (sep: TermSep | CardSep): SepKind => (typeof sep === 'string' ? sep : 'custom');

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <span className="field-label" id={id}>
        {label}
      </span>
      <div className="segmented import-segmented" role="group" aria-labelledby={id}>
        {options.map(([v, text]) => (
          <button key={v} type="button" className="segmented-option" aria-pressed={value === v} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function summary(counts: ImportCounts, unreadable: { line: number; reason: UnreadableReason }[], backup: boolean): string {
  const parts = [plural(counts.cards, 'new card')];
  if (backup && counts.decks) parts.push(plural(counts.decks, 'new deck'));
  if (counts.duplicates) parts.push(`${plural(counts.duplicates, 'duplicate')} skipped`);
  if (counts.alreadyThere) parts.push(`${counts.alreadyThere} already in your decks`);
  const bad = backup ? counts.unreadable : unreadable.length;
  if (bad) {
    const shown = unreadable.slice(0, 3).map((u) => `line ${u.line}: ${REASON[u.reason]}`);
    const more = unreadable.length > 3 ? `; ${unreadable.length - 3} more` : '';
    const detail = shown.length ? ` (${shown.join('; ')}${more})` : '';
    parts.push(`${plural(bad, backup ? 'record' : 'row')} couldn’t be read${detail}`);
  }
  return `${parts.join(', ')}.`;
}

const preview = (text: string, cloze: boolean) => plainText(cloze ? clozeAllRevealed(text) : text);

/** A text import into a new deck, waiting for its study plan. */
export interface PlanRequest {
  count: number;
  deckName: string;
  finish: (studyPlan: StudyPlan) => void;
}

interface FormProps {
  /** Cancel. */
  onClose: () => void;
  /** After importing; defaults to onClose. */
  onDone?: () => void;
  deckId?: Id;
  /** My decks: a text import into a new deck asks for a study plan first, so its button says Next. */
  onNext?: (request: PlanRequest) => void;
}

export function ImportForm({ onClose, onDone = onClose, deckId, onNext }: FormProps) {
  const data = useData();
  const navigate = useNavigate();
  const ids = { file: useId(), fileError: useId(), paste: useId(), pasteError: useId(), dest: useId(), name: useId(), nameError: useId(), custom: useId(), customCard: useId() };

  const [source, setSource] = useState<'file' | 'paste'>('file');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const [termSep, setTermSep] = useState<TermSep | null>(null);
  const [cardSep, setCardSep] = useState<CardSep | null>(null);
  const [keepProgress, setKeepProgress] = useState(true);
  const [dest, setDest] = useState<string>(NEW_DECK);
  const [name, setName] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const targetDeck = deckId ? data.decks.find((d) => d.id === deckId) : undefined;
  const rawText = source === 'file' ? (file?.text ?? '') : pasted;
  const fileName = source === 'file' ? file?.name : undefined;
  const pasteTooBig = source === 'paste' && pasted.length > TEXT_MAX_BYTES;

  // Typing re-parses after a short pause; a picked file shows at once.
  const [text, setText] = useState(rawText);
  useEffect(() => {
    if (source === 'file') {
      setText(rawText);
      return;
    }
    const timer = window.setTimeout(() => setText(rawText), 150);
    return () => window.clearTimeout(timer);
  }, [rawText, source]);

  const backupResult = useMemo(
    () => (source === 'file' && file && /\.json$/i.test(file.name) ? parseBackup(file.text) : null),
    [source, file],
  );
  const backup = backupResult?.ok ? backupResult.backup : null;
  const backupError = backupResult && !backupResult.ok ? backupResult.message : null;
  const textMode = !backupResult && !pasteTooBig && text.trim() !== '';

  const detected = useMemo(() => detectOptions(text, fileName), [text, fileName]);
  const options = useMemo(() => ({ termSep: termSep ?? detected.termSep, cardSep: cardSep ?? detected.cardSep }), [termSep, cardSep, detected]);
  const parsed = useMemo(() => (textMode ? parseText(text, options) : null), [textMode, text, options]);

  const suggestedName = parsed?.anki?.deckName ?? (fileName ? fileName.replace(/\.[^.]+$/, '') : '');
  const deckName = (name ?? suggestedName).slice(0, NAME_MAX);
  const toNewDeck = !deckId && dest === NEW_DECK;
  const target: TextTarget = deckId ? { deckId } : toNewDeck ? { newDeck: { name: deckName } } : { deckId: dest };

  const plan = useMemo(() => {
    const clock = { today: todayKey(), now: Date.now() };
    if (backup) return planBackupImport(data, backup, { ...clock, keepProgress });
    if (parsed) return planTextImport(data, parsed.rows, target, clock);
    return null;
    // target is rebuilt each render, so depend on its parts.
  }, [data, backup, keepProgress, parsed, deckId, dest, deckName]);

  const deckOptions = useMemo(() => data.decks.map((d) => ({ id: d.id, label: deckPath(data, d) })), [data]);

  async function pickFile(picked: File | undefined) {
    setFile(null);
    setFileError(null);
    setTermSep(null);
    setCardSep(null);
    setName(null);
    if (!picked) return;
    if (/\.apkg$/i.test(picked.name)) {
      setFileError('Anki packages can’t be opened yet. In Anki, export your deck as Notes in Plain Text and import that file.');
      return;
    }
    const isJson = /\.json$/i.test(picked.name);
    if (picked.size > (isJson ? BACKUP_MAX_BYTES : TEXT_MAX_BYTES)) {
      setFileError(`This file is too big to import (the limit is ${isJson ? 50 : 10} MB).`);
      return;
    }
    try {
      setFile({ name: picked.name, text: await picked.text() });
    } catch {
      setFileError('This file couldn’t be read. Try saving it again, or paste the text instead.');
    }
  }

  const counts = plan?.counts;
  const total = counts ? counts.cards : 0;
  const canImport = !!counts && (total > 0 || (!!backup && counts.decks > 0)) && !busy;
  const errorText = fileError ?? backupError;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!plan || !canImport) return;
    if (toNewDeck && !backup && !deckName.trim()) {
      setNameError('Give the new deck a name.');
      document.getElementById(ids.name)?.focus();
      return;
    }
    const asksPlan = !!onNext && toNewDeck && !backup;
    if (asksPlan) {
      const chosen = plan;
      onNext({ count: total, deckName: deckName.trim(), finish: (studyPlan) => void finish(chosen, studyPlan) });
      return;
    }
    await finish(plan);
  }

  async function finish(chosen: NonNullable<typeof plan>, studyPlan?: StudyPlan) {
    setBusy(true);
    let imagesFailed = 0;
    if (backup) imagesFailed = (await writeBackupImages(backup)).failed;
    const result = importData(chosen, { studyPlan });
    const added = result.cards ? `Added ${plural(result.cards, 'card')}.` : `Added ${plural(result.decks, 'deck')}.`;
    const skipped = result.duplicates ? ` Skipped ${plural(result.duplicates, 'duplicate')}.` : '';
    const images = imagesFailed ? ` ${plural(imagesFailed, 'card image')} couldn’t be saved.` : '';
    showToast(`${added}${skipped}${images}`, imagesFailed ? { tone: 'error' } : {});
    if (studyPlan) ding();
    onDone();
    if (!backup && toNewDeck && result.deckId) navigate(`/decks/${result.deckId}`);
  }

  const rows = plan?.cards.slice(0, PREVIEW_ROWS) ?? [];
  const backupDecks = backup?.decks ?? [];

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <Segmented
        label="Import from"
        value={source}
        options={[
          ['file', 'File'],
          ['paste', 'Paste text'],
        ]}
        onChange={(v) => {
          setSource(v);
          setTermSep(null);
          setCardSep(null);
        }}
      />

      {source === 'file' ? (
        <div className="field">
          <label className="field-label" htmlFor={ids.file}>
            Choose a file
          </label>
          <input
            id={ids.file}
            className="input"
            type="file"
            accept=".json,.txt,.csv,.tsv"
            aria-invalid={errorText ? true : undefined}
            aria-describedby={`${ids.file}-hint${errorText ? ` ${ids.fileError}` : ''}`}
            onChange={(e) => void pickFile(e.target.files?.[0])}
          />
          <p id={`${ids.file}-hint`} className="field-hint">
            A Capi’s Deck backup (.json), or cards as CSV, TSV or text, such as Anki’s “Notes in Plain Text” export.
          </p>
          {errorText && (
            <p id={ids.fileError} className="field-error">
              {errorText}
            </p>
          )}
        </div>
      ) : (
        <div className="field">
          <label className="field-label" htmlFor={ids.paste}>
            Paste your cards
          </label>
          <textarea
            id={ids.paste}
            className="textarea"
            rows={6}
            value={pasted}
            placeholder={'One card per line, for example:\nmitochondria\tthe cell’s power plant'}
            aria-invalid={pasteTooBig ? true : undefined}
            aria-describedby={pasteTooBig ? ids.pasteError : undefined}
            onChange={(e) => setPasted(e.target.value)}
          />
          {pasteTooBig && (
            <p id={ids.pasteError} className="field-error">
              That’s too much text to import at once (the limit is 10 MB).
            </p>
          )}
        </div>
      )}

      {backup && (
        <>
          <p className="field-hint">
            A backup restores decks, cards, card images and study progress; study history, notes and settings aren’t part of it.
            {deckId && ' It adds its own decks, not cards into this deck.'}
          </p>
          <label className="check">
            <input type="checkbox" checked={keepProgress} onChange={(e) => setKeepProgress(e.target.checked)} />
            Keep study progress
          </label>
          {backupDecks.length > 0 && (
            <div className="field">
              <span className="field-label">Decks in this file</span>
              <ul className="import-notes">
                {backupDecks.slice(0, 10).map((d, i) => (
                  <li key={`${d.id}-${i}`}>{d.name}</li>
                ))}
                {backupDecks.length > 10 && <li>and {backupDecks.length - 10} more</li>}
              </ul>
            </div>
          )}
        </>
      )}

      {textMode && (
        <>
          <Segmented<SepKind>
            label="Between term and definition"
            value={kindOf(options.termSep)}
            options={[
              ['tab', 'Tab'],
              ['comma', 'Comma'],
              ['semicolon', 'Semicolon'],
              ['custom', 'Custom'],
            ]}
            onChange={(v) => setTermSep(v === 'custom' ? { custom: '' } : (v as TermSep))}
          />
          {typeof options.termSep === 'object' && (
            <div className="field">
              <label className="field-label" htmlFor={ids.custom}>
                Custom separator between term and definition
              </label>
              <input
                id={ids.custom}
                className="input"
                value={options.termSep.custom}
                placeholder="For example, a space, dash and space"
                autoComplete="off"
                onChange={(e) => setTermSep({ custom: e.target.value })}
              />
            </div>
          )}
          <Segmented<SepKind>
            label="Between cards"
            value={kindOf(options.cardSep)}
            options={[
              ['newline', 'New line'],
              ['semicolon', 'Semicolon'],
              ['blankline', 'Blank line'],
              ['custom', 'Custom'],
            ]}
            onChange={(v) => setCardSep(v === 'custom' ? { custom: '' } : (v as CardSep))}
          />
          {typeof options.cardSep === 'object' && (
            <div className="field">
              <label className="field-label" htmlFor={ids.customCard}>
                Custom separator between cards
              </label>
              <input
                id={ids.customCard}
                className="input"
                value={options.cardSep.custom}
                autoComplete="off"
                onChange={(e) => setCardSep({ custom: e.target.value })}
              />
            </div>
          )}

          {deckId ? (
            <p className="field-hint">The cards go into “{targetDeck?.name ?? 'this deck'}”.</p>
          ) : (
            <div className="field">
              <label className="field-label" htmlFor={ids.dest}>
                Add the cards to
              </label>
              <select id={ids.dest} className="select" value={dest} onChange={(e) => setDest(e.target.value)}>
                <option value={NEW_DECK}>New deck</option>
                {deckOptions.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {toNewDeck && (
            <div className="field">
              <label className="field-label" htmlFor={ids.name}>
                New deck name
              </label>
              <input
                id={ids.name}
                className="input"
                value={deckName}
                maxLength={NAME_MAX}
                autoComplete="off"
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? ids.nameError : undefined}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError(null);
                }}
              />
              {nameError && (
                <p id={ids.nameError} className="field-error">
                  {nameError}
                </p>
              )}
            </div>
          )}
        </>
      )}

      {counts && (
        <div className="field">
          <p role="status">{summary(counts, parsed?.unreadable ?? [], !!backup)}</p>
          {(parsed?.anki?.mediaDropped || parsed?.extraColumns || backup?.skipped.images) ? (
            <ul className="import-notes">
              {!!parsed?.anki?.mediaDropped && (
                <li>{plural(parsed.anki.mediaDropped, 'image or sound', 'images and sounds')} left out; only text is imported.</li>
              )}
              {!!parsed?.extraColumns && <li>Only the first two columns are used; {plural(parsed.extraColumns, 'more column')} ignored.</li>}
              {!!backup?.skipped.images && <li>{plural(backup.skipped.images, 'image')} in the file couldn’t be read.</li>}
            </ul>
          ) : null}
          {rows.length > 0 && (
            <div className="import-preview">
              <table>
                <caption className="visually-hidden">
                  {rows.length < total ? `First ${rows.length} of ${total} cards` : 'Cards to import'}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Front</th>
                    <th scope="col">Back</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id}>
                      <td>{preview(c.front, c.type === 'cloze')}</td>
                      <td>{preview(c.back, c.type === 'cloze')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={!canImport}>
          {onNext && toNewDeck && !backup
            ? 'Next'
            : backup && total === 0 && counts && counts.decks > 0
              ? `Import ${plural(counts.decks, 'deck')}`
              : `Import ${plural(total, 'card')}`}
        </button>
      </div>
    </form>
  );
}
