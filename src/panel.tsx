import {
  atom, Badge, Button, Callout, Collapsible, EmptyState, Heading, List, ListItem, plugin, read,
  RelativeTime, Row, set, settings, Spinner, Stack, Switch, Text, type PanelContext
} from 'orca'
import type { Item, State } from './protocol'

const state = atom<State | null>(null)
const auto = atom(false)
/** Paths shown when the person pressed 정리; only these are removed. */
const confirming = atom<string[] | null>(null)

export function setup(ctx: PanelContext): void {
  const loadAuto = () => void settings.get('autoClean').then((value) => set(auto, value === true))
  ctx.subscriptions.push(
    plugin.on('janitor.changed', (next) => set(state, next)),
    settings.onDidChange(loadAuto))
  loadAuto()
  void plugin.request('janitor.state').then((next) => {
    set(state, next)
    if (next.scannedAt === null) void plugin.request('janitor.scan')
  })
}

async function clean(paths: string[]): Promise<void> {
  set(confirming, null)
  await plugin.request('janitor.clean', { paths })
}

function Items({ items, label }: { items: Item[]; label: string }) {
  return (
    <List label={label}>
      {items.map((item) => (
        <ListItem key={item.path} title={item.path.split('/').pop()} description={item.reason} />
      ))}
    </List>
  )
}

export default function Panel() {
  const now = read(state)
  if (!now) return <Spinner label="불러오는 중" />
  const by = (action: Item['action']) => now.items.filter((item) => item.action === action)
  const targets = by('would remove')
  const pending = read(confirming)
  const failed = by('failed')
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Worktree 정리</Heading>
        <Badge tone={targets.length ? 'warning' : 'neutral'}>{targets.length}</Badge>
      </Row>
      <Switch
        label="매일 자동 정리"
        checked={read(auto)}
        onChange={(on) => settings.set('autoClean', on)}
      />
      {now.error ? <Callout tone="danger" title="실행 실패">{now.error}</Callout> : null}
      {now.busy ? <Spinner label={now.busy === 'scan' ? '검사 중' : '정리 중'} /> : null}
      {pending ? (
        <Callout tone="warning" title={`worktree ${pending.length}개를 삭제할까요?`}>
          <Stack gap="sm">
            <Text size="sm">폴더는 복구할 수 없습니다. 브랜치는 남습니다.</Text>
            <Row gap="xs">
              <Button tone="danger" onPress={() => clean(pending)}>삭제</Button>
              <Button variant="ghost" onPress={() => set(confirming, null)}>취소</Button>
            </Row>
          </Stack>
        </Callout>
      ) : (
        <Row gap="xs">
          <Button
            icon="refresh"
            variant="outline"
            disabled={now.busy !== null}
            onPress={() => plugin.request('janitor.scan')}
          >
            검사
          </Button>
          <Button
            icon="delete"
            disabled={now.busy !== null || targets.length === 0}
            onPress={() => set(confirming, targets.map((item) => item.path))}
          >
            정리
          </Button>
        </Row>
      )}
      {targets.length ? <Items label="정리 대상" items={targets} /> : null}
      {!targets.length && !now.busy && now.scannedAt ? (
        <EmptyState icon="check" title="정리할 worktree 없음" />
      ) : null}
      {failed.length ? (
        <Collapsible title={`실패 ${failed.length}개`} defaultOpen>
          <Items label="실패" items={failed} />
        </Collapsible>
      ) : null}
      {by('removed').length ? (
        <Collapsible title={`방금 삭제 ${by('removed').length}개`}>
          <Items label="삭제됨" items={by('removed')} />
        </Collapsible>
      ) : null}
      {by('keep').length ? (
        <Collapsible title={`유지 ${by('keep').length}개`}>
          <Items label="유지" items={by('keep')} />
        </Collapsible>
      ) : null}
      {now.scannedAt ? (
        <Text muted size="xs">마지막 실행 <RelativeTime at={now.scannedAt} /></Text>
      ) : null}
    </Stack>
  )
}
