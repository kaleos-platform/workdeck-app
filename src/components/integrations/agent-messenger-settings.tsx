'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export type MessengerAgent = {
  id: string
  name: string
  executor: string
  persona: string | null
  model: string | null
  callWord: string | null
  iconUrl: string | null
  restrictMembers: boolean
  allowedUserIds: string[]
}
export type MessengerMember = {
  userId: string
  user: { email: string; name: string | null }
}

const EXECUTOR_LABEL: Record<string, string> = { workdeck: 'Workdeck', hermes: 'Hermes' }
const orNull = (v: string) => v.trim() || null

export function AgentMessengerSettings({
  agent,
  members,
  pending,
  error,
  onClose,
  onSave,
}: {
  agent: MessengerAgent
  members: MessengerMember[]
  pending: boolean
  error: string | null
  onClose: () => void
  onSave: (body: Record<string, unknown>) => void
}) {
  const [executor, setExecutor] = useState(agent.executor)
  const [persona, setPersona] = useState(agent.persona ?? '')
  const [model, setModel] = useState(agent.model ?? '')
  const [callWord, setCallWord] = useState(agent.callWord ?? '')
  const [iconUrl, setIconUrl] = useState(agent.iconUrl ?? '')
  const [restrict, setRestrict] = useState(agent.restrictMembers)
  // 탈퇴한 구성원 id 가 남아 있으면 저장이 400 이므로 현재 구성원만 남긴다.
  const initialAllowed = agent.allowedUserIds.filter((id) => members.some((m) => m.userId === id))
  const [allowed, setAllowed] = useState<string[]>(initialAllowed)
  const hermes = executor === 'hermes'
  const nobody = restrict && allowed.length === 0

  // 바뀐 항목만 보낸다 — 실행기·구성원 제한은 단계 인증이 필요해서, 안 바꿨으면 요청에 넣지 않는다.
  function submit() {
    const body: Record<string, unknown> = {}
    if (executor !== agent.executor) body.executor = executor
    // hermes 는 페르소나·모델을 Hermes 에서 정하므로 보내지 않는다.
    if (!hermes && persona !== (agent.persona ?? '')) body.persona = orNull(persona)
    if (!hermes && model !== (agent.model ?? '')) body.model = orNull(model)
    if (callWord !== (agent.callWord ?? '')) body.callWord = orNull(callWord)
    if (iconUrl !== (agent.iconUrl ?? '')) body.iconUrl = orNull(iconUrl)
    const same = [...allowed].sort().join() === [...initialAllowed].sort().join()
    if (restrict !== agent.restrictMembers || !same) {
      body.restrictMembers = restrict
      body.allowedUserIds = allowed
    }
    if (Object.keys(body).length === 0) return onClose()
    onSave(body)
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[90dvh] flex-col">
        <DialogHeader>
          <DialogTitle>메신저 설정 — {agent.name}</DialogTitle>
          <DialogDescription>
            Slack 등 메신저에서 이 에이전트를 부르는 방식입니다.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 text-sm">
          <div className="space-y-1.5">
            <Label htmlFor="msg-executor">실행기</Label>
            <Select value={executor} onValueChange={setExecutor}>
              <SelectTrigger id="msg-executor" className="w-40" aria-label="실행기">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(EXECUTOR_LABEL).map(([v, l]) => (
                  <SelectItem
                    key={v}
                    value={v}
                    disabled={v === 'hermes' && agent.executor !== 'hermes'}
                  >
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Hermes 연결기 설치 후 사용할 수 있습니다
            </p>
            {hermes && (
              <p className="text-xs text-muted-foreground">
                Hermes 설정 사용 — 페르소나와 모델은 Hermes 에서 정합니다.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="msg-persona">페르소나</Label>
            <Textarea
              id="msg-persona"
              rows={4}
              maxLength={8000}
              disabled={hermes}
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="msg-model">모델</Label>
              <Input
                id="msg-model"
                placeholder="claude-sonnet-4-5"
                disabled={hermes}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="msg-callword">호출어</Label>
              <Input
                id="msg-callword"
                placeholder="max"
                maxLength={20}
                value={callWord}
                onChange={(e) => setCallWord(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="msg-icon">아이콘 주소</Label>
            <Input
              id="msg-icon"
              placeholder="https://"
              maxLength={500}
              value={iconUrl}
              onChange={(e) => setIconUrl(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <label className="flex min-h-11 items-center gap-2 sm:min-h-0">
              <Checkbox
                aria-label="선택한 구성원만 사용"
                checked={restrict}
                onCheckedChange={(v) => setRestrict(v === true)}
              />
              선택한 구성원만 사용
            </label>
            {restrict && (
              <ul className="space-y-1">
                {members.map((m) => (
                  <li key={m.userId}>
                    <label className="flex min-h-11 items-center gap-2 sm:min-h-0">
                      <Checkbox
                        aria-label={m.user.name ?? m.user.email}
                        checked={allowed.includes(m.userId)}
                        onCheckedChange={(v) =>
                          setAllowed((prev) =>
                            v === true ? [...prev, m.userId] : prev.filter((x) => x !== m.userId)
                          )
                        }
                      />
                      <span>{m.user.name ?? m.user.email}</span>
                      {m.user.name && (
                        <span className="text-xs text-muted-foreground">{m.user.email}</span>
                      )}
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {nobody && (
              <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
                아무도 사용할 수 없음 — 구성원을 한 명 이상 고르세요.
              </p>
            )}
          </div>
          {error && <p className="text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button onClick={submit} disabled={pending}>
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
