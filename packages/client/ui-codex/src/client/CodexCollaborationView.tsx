/**
 * Codex collaboration view: one conversation.view tab rendering the live
 * run snapshots from the `codex` session projection (throttled `codex/run`
 * events pushed by the host), with the logged tool-call records as the
 * fallback for sessions without a projection. Read-only surface — live
 * actions (interrupt, continue, status) stay model tools by design, so this
 * component owns no stores, no wire, and no mutation verbs.
 */
import { useMemo } from 'react'
import type { ConvViewProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatSnapshot, ToolCallBlock } from '@deepseek-ai/dsh-client-runtime/client'
import type { CodexRunSnapshot } from '@deepseek-ai/dsh-codex/client'
import { deriveCodexRecords, type CodexRecord } from './codex-record.ts'
import css from './codex-view.module.css'

function collectToolBlocks(chat: ChatSnapshot): readonly ToolCallBlock[] {
  const blocks: ToolCallBlock[] = []
  for (const node of chat.nodes.values()) {
    if (node.kind === 'tool-call' && typeof node.data === 'object' && node.data !== null) {
      blocks.push(node.data as ToolCallBlock)
    }
  }
  return blocks
}

function statusLabel(status: CodexRunSnapshot['status'], t: PropsLocale<'codex'>['t']): string {
  switch (status) {
    case 'running': return t('record.running')
    case 'completed': return t('record.completed')
    case 'failed': return t('record.failed')
    case 'interrupted': return t('status.interrupt')
  }
}

function recordStatusLabel(record: CodexRecord, t: PropsLocale<'codex'>['t']): string {
  switch (record.status) {
    case 'running': return t('record.running')
    case 'completed': return t('record.completed')
    case 'failed': return t('record.failed')
  }
}

function fieldValue(record: { role?: string; writeOwner?: string }, key: 'role' | 'writeOwner', t: PropsLocale<'codex'>['t']): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  return t(key === 'role' ? `role.${value}` as 'role.analysis' : `owner.${value}` as 'owner.deepseek')
}

export function CodexCollaborationView({
  useSession, useProjection, t,
}: ConvViewProps & PropsLocale<'codex'>) {
  const runs = useProjection('codex')
  const chat = useSession(snapshot => snapshot.chat)
  const records = useMemo(() => deriveCodexRecords(collectToolBlocks(chat)), [chat])

  const header = (
    <div className={css.banner}>
      <span className={css.bannerMode}>{t('header.mode')}：{t('header.modeAsk')}</span>
      <span className={css.bannerQuota}>{t('header.quotaNote')}</span>
      <span className={css.bannerHint}>{t('header.connectionHint')}</span>
    </div>
  )
  const actions = (
    <div className={css.actions}>
      <span>{t('action.interruptHint')}</span>
      <span>{t('action.continueHint')}</span>
    </div>
  )

  // The projection is the live channel; logged records are the fallback for
  // sessions opened before the projection shipped.
  if (runs !== undefined && runs.length > 0) {
    return (
      <div className={css.root}>
        {header}
        {runs.map(run => <RunCard key={run.threadId} run={run} t={t} />)}
        {actions}
      </div>
    )
  }
  return (
    <div className={css.root}>
      {header}
      {records.length === 0
        ? <div className={css.empty}>{t('empty')}</div>
        : records.map(record => <RecordCard key={record.callId} record={record} t={t} />)}
      {actions}
    </div>
  )
}

function RunCard({ run, t }: { run: CodexRunSnapshot; t: PropsLocale<'codex'>['t'] }) {
  return (
    <article className={css.card} data-status={run.status}>
      <header className={css.cardHead}>
        <span className={css.cardName}>{run.tool}</span>
        <span className={css.cardStatus}>{statusLabel(run.status, t)}</span>
      </header>
      <dl className={css.fields}>
        <Field label={t('field.thread')} value={run.threadId} mono />
        <Field label={t('field.role')} value={fieldValue(run, 'role', t)} />
        <Field label={t('field.writeOwner')} value={fieldValue(run, 'writeOwner', t)} />
        <Field label={t('field.permissionMode')} value={run.permissionMode} />
        <Field label={t('field.externalImpact')} value={run.externalImpact} />
        <Field label={t('field.cwd')} value={run.cwd} />
        {run.connection === undefined
          ? null
          : <Field label="Codex" value={`${run.connection.authType}${run.connection.planType === null ? '' : ` (${run.connection.planType})`}`} />}
        {run.inputTokens === undefined && run.outputTokens === undefined
          ? null
          : <Field label="Tokens" value={`${run.inputTokens ?? 0} in / ${run.outputTokens ?? 0} out`} />}
      </dl>
      {run.prompt === undefined
        ? null
        : <p className={css.prompt} title={run.prompt}>{run.prompt}</p>}
      {run.planText === undefined || run.planText.length === 0
        ? null
        : <pre className={css.result}>{run.planText}</pre>}
      {run.messageText === undefined || run.messageText.length === 0
        ? null
        : <pre className={css.result}>{run.messageText}</pre>}
      {run.commands === undefined || run.commands.length === 0
        ? null
        : <ul className={css.commands}>
          {run.commands.map(command => (
            <li key={command.command}>
              <code>{command.command}</code>（exit {command.exitCode === null ? 'null' : command.exitCode}）
            </li>
          ))}
        </ul>}
      {run.fileChanges === undefined
        ? null
        : <p className={css.fileChanges}>{run.fileChanges} 个文件变化</p>}
      {run.finalAnswer === undefined || run.finalAnswer.length === 0
        ? null
        : <pre className={css.answer}>{run.finalAnswer}</pre>}
      {run.errorMessage === undefined
        ? null
        : <pre className={css.error}>{run.errorMessage}</pre>}
    </article>
  )
}

function RecordCard({ record, t }: { record: CodexRecord; t: PropsLocale<'codex'>['t'] }) {
  const threadId = record.args.threadId ?? record.resultThreadId
  return (
    <article className={css.card} data-status={record.status}>
      <header className={css.cardHead}>
        <span className={css.cardName}>{record.name}</span>
        <span className={css.cardStatus}>{recordStatusLabel(record, t)}</span>
      </header>
      <dl className={css.fields}>
        <Field label={t('field.reason')} value={record.args.reason ?? ''} />
        <Field label={t('field.role')} value={fieldValue(record.args, 'role', t) ?? ''} />
        <Field label={t('field.writeOwner')} value={fieldValue(record.args, 'writeOwner', t) ?? ''} />
        <Field label={t('field.permissionMode')} value={record.args.permissionMode ?? ''} />
        <Field label={t('field.externalImpact')} value={record.args.externalImpact ?? ''} />
        <Field label={t('field.cwd')} value={record.args.cwd ?? ''} />
        <Field label={t('field.expectedOutput')} value={record.args.expectedOutput ?? ''} />
        <Field label={t('field.thread')} value={threadId ?? ''} mono />
      </dl>
      {record.args.prompt === undefined
        ? null
        : <p className={css.prompt} title={record.args.prompt}>{record.args.prompt}</p>}
      {record.resultText === undefined
        ? null
        : <pre className={css.result}>{record.resultText}</pre>}
    </article>
  )
}

function Field({ label, value, mono = false }: { label: string; value: string | undefined; mono?: boolean }) {
  if (value === undefined || value.length === 0) return null
  return (
    <div className={css.field}>
      <dt className={css.fieldLabel}>{label}</dt>
      <dd className={mono ? css.fieldValueMono : css.fieldValue}>{value}</dd>
    </div>
  )
}
