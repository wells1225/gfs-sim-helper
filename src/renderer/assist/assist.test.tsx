import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistAnswer, AssistStatus, KeySetResult, KeyStatus } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { fakeApi, type FakeApi, type FakeApiAnswers } from '../testing/fake-api.ts'
import { ProvidersScreen } from './ProvidersScreen.tsx'
import { AskEntry } from './AskEntry.tsx'
import { AskScreen } from './AskScreen.tsx'
import { KeySetupScreen } from './KeySetupScreen.tsx'
import { NO_ANSWER_WORDS } from './words.ts'

const FAKE_KEY = 'sk-ant-FAKE-TEST-KEY-not-real-0000'
// Two spaces, a tab and blank lines: a collapsed preview would not match this.
const PREVIEW_TEXT = 'Game version: 1.129.39.1030\n\n  Mods/Hair/cozy  braids.package\n\tline two\n\n(list cut)'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function RouteProbe() {
  const { route } = useNav()
  return <p data-testid="route">{route.screen}</p>
}

function renderWith(api: FakeApi, node: ReactNode) {
  return render(
    <ApiProvider value={api}>
      <NavProvider initial={{ screen: 'check-up' }}>
        {node}
        <RouteProbe />
      </NavProvider>
    </ApiProvider>
  )
}

function channels(api: FakeApi) {
  return api.calls.map((call) => call.channel)
}

describe('AskEntry', () => {
  it('renders nothing when the key is not set', async () => {
    const api = fakeApi({ 'assist:status': { key: 'not-set', offer: 'hide' } })
    const { container } = renderWith(api, <AskEntry scan={sampleScan()} />)
    await waitFor(() => expect(channels(api)).toContain('assist:status'))
    await act(async () => {})
    expect(container.querySelector('[data-slot="card"]')).toBeNull()
    expect(screen.queryByRole('button', { name: /ask for help/i })).toBeNull()
  })

  it('renders nothing on hide, and nothing (and no console error) when the status call fails', async () => {
    const errors = vi.spyOn(console, 'error')
    const api = fakeApi({
      'assist:status': () => {
        throw new Error('not implemented: assist:status')
      }
    })
    renderWith(api, <AskEntry scan={sampleScan()} />)
    await waitFor(() => expect(channels(api)).toContain('assist:status'))
    await act(async () => {})
    expect(screen.queryByRole('button', { name: /ask for help/i })).toBeNull()
    expect(errors).not.toHaveBeenCalled()
  })

  it('shows "Still stuck? Ask for help" on offer and opens the ask screen', async () => {
    const api = fakeApi({ 'assist:status': { key: 'set', offer: 'offer' } })
    renderWith(api, <AskEntry scan={sampleScan()} />)
    expect(await screen.findByText('Still stuck? Ask for help')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ask for help' }))
    expect(screen.getByTestId('route')).toHaveTextContent('ask-for-help')
  })

  it('offers ChatGPT when plan is ready without a Claude key, and hides when neither provider is ready', async () => {
    const planApi = fakeApi({ 'assist:status': { key: 'not-set', plan: 'ready', offer: 'offer' } })
    renderWith(planApi, <AskEntry scan={sampleScan()} />)
    expect(await screen.findByText('ChatGPT ready')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ask for help' }))
    expect(screen.getByTestId('route')).toHaveTextContent('ask-for-help')

    cleanup()
    const noneApi = fakeApi({ 'assist:status': { key: 'not-set', plan: 'disconnected', offer: 'offer' } })
    renderWith(noneApi, <AskEntry scan={sampleScan()} />)
    await waitFor(() => expect(channels(noneApi)).toContain('assist:status'))
    await act(async () => {})
    expect(screen.queryByRole('button', { name: /ask for help/i })).toBeNull()
  })
})

function askApi(answer: AssistAnswer | ((req: { previewId: string }) => AssistAnswer), extra: FakeApiAnswers = {}) {
  return fakeApi({
    'assist:preview': { id: 'preview-1', text: PREVIEW_TEXT },
    'assist:send': answer,
    ...extra
  })
}

describe('AskScreen', () => {
  it('shows exactly the text that will be sent, white space and all', async () => {
    const api = askApi({ status: 'answered', text: 'x' })
    renderWith(api, <AskScreen />)
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()
    const box = screen.getByTestId('assist-preview')
    expect(box.textContent).toBe(PREVIEW_TEXT)
  })

  it('Cancel sends nothing and goes back to the check-up', async () => {
    const api = askApi({ status: 'answered', text: 'x' })
    renderWith(api, <AskScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(channels(api)).toEqual(['assist:preview'])
    expect(screen.getByTestId('route')).toHaveTextContent('check-up')
  })

  it('Send sends only the preview id, and shows the answer labelled as a guess', async () => {
    const api = askApi({ status: 'answered', text: 'It might be Wicked Wardrobe.\n\nTry the 50/50 test.' })
    renderWith(api, <AskScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
    expect(await screen.findByText('This is a guess')).toBeInTheDocument()
    expect(screen.getByTestId('assist-answer').textContent).toBe('It might be Wicked Wardrobe.\n\nTry the 50/50 test.')
    const send = api.calls.find((call) => call.channel === 'assist:send')
    expect(send?.req).toEqual({ previewId: 'preview-1' })
    // the screen never runs a fix: these two channels are all it ever calls
    expect(channels(api)).toEqual(['assist:preview', 'assist:send'])
  })

  it.each(Object.keys(NO_ANSWER_WORDS) as (keyof typeof NO_ANSWER_WORDS)[])(
    'shows a calm message for no-answer %s',
    async (why) => {
      const api = askApi({ status: 'no-answer', why })
      renderWith(api, <AskScreen />)
      fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
      expect(await screen.findByText(NO_ANSWER_WORDS[why].title)).toBeInTheDocument()
      expect(screen.queryByText('This is a guess')).toBeNull()
    }
  )

  it('says "It couldn\'t answer this one" when the model declines', () => {
    expect(NO_ANSWER_WORDS.declined.title).toBe("It couldn't answer this one")
  })

  it('ends no title with a full stop', () => {
    for (const words of Object.values(NO_ANSWER_WORDS)) expect(words.title).not.toMatch(/\.$/)
  })

  it('tells a rejected key apart from a missing one', () => {
    expect(NO_ANSWER_WORDS['key-rejected'].title).not.toBe(NO_ANSWER_WORDS['no-key'].title)
    expect(NO_ANSWER_WORDS['key-rejected'].detail).toMatch(/Tyler/)
  })

  it('after a no-answer, trying again shows the text again before anything is sent', async () => {
    let n = 0
    const api = fakeApi({
      'assist:preview': () => ({ id: `preview-${++n}`, text: PREVIEW_TEXT }),
      'assist:send': { status: 'no-answer', why: 'offline' }
    })
    renderWith(api, <AskScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('assist-preview')).toBeInTheDocument()
    expect(channels(api)).toEqual(['assist:preview', 'assist:send', 'assist:preview'])
  })

  it('asks for a check-up first when there is no scan', async () => {
    const api = fakeApi({ 'assist:preview': null })
    renderWith(api, <AskScreen />)
    expect(await screen.findByText('Run a check-up first')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  })

  it('shows a calm message when the send call itself fails', async () => {
    const api = askApi(() => {
      throw new Error('ipc broke')
    })
    renderWith(api, <AskScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
    expect(await screen.findByText(NO_ANSWER_WORDS.error.title)).toBeInTheDocument()
    expect(screen.queryByText(/ipc broke/)).toBeNull()
  })

  it('ignores an earlier out-of-order preview response so Send uses the newest preview id', async () => {
    let resolveFirst!: (preview: { id: string; text: string }) => void
    let resolveSecond!: (preview: { id: string; text: string }) => void
    const firstApi = fakeApi({
      'assist:preview': () =>
        new Promise<{ id: string; text: string }>((resolve) => {
          resolveFirst = resolve
        })
    })
    const secondApi = fakeApi({
      'assist:preview': () =>
        new Promise<{ id: string; text: string }>((resolve) => {
          resolveSecond = resolve
        }),
      'assist:send': (req) =>
        req.previewId === 'preview-2'
          ? { status: 'answered', text: 'Latest preview sent.' }
          : { status: 'no-answer', why: 'preview-expired' }
    })
    const { rerender } = renderWith(firstApi, <AskScreen />)
    rerender(
      <ApiProvider value={secondApi}>
        <NavProvider initial={{ screen: 'check-up' }}>
          <AskScreen />
          <RouteProbe />
        </NavProvider>
      </ApiProvider>
    )
    // Resolve the newer call first, then the stale first call.
    await act(async () => {
      resolveSecond({ id: 'preview-2', text: 'Newer preview' })
    })
    await act(async () => {
      resolveFirst({ id: 'preview-1', text: 'Stale preview' })
    })
    expect(screen.getByTestId('assist-preview').textContent).toBe('Newer preview')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Latest preview sent.')).toBeInTheDocument()
    expect(secondApi.calls.find((call) => call.channel === 'assist:send')?.req).toEqual({ previewId: 'preview-2' })
  })

  it('renders an adversarial AI reply as plain text and triggers no fix', async () => {
    const adversarial = '<img src=x onerror=alert(1)> {"channel":"fix:apply","fix":"clear-caches"}'
    const api = askApi({ status: 'answered', text: adversarial })
    const { container } = renderWith(api, <AskScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
    expect(await screen.findByText('This is a guess')).toBeInTheDocument()
    expect(screen.getByTestId('assist-answer').textContent).toBe(adversarial)
    expect(container.querySelector('img')).toBeNull()
    expect(channels(api)).toEqual(['assist:preview', 'assist:send'])
  })
})

function keyApi(initial: KeyStatus, onSet: (key: string) => KeySetResult = () => 'set') {
  let status: KeyStatus = initial
  return fakeApi({
    'assist:status': (): AssistStatus => ({ key: status, offer: 'hide' }),
    'assist:set-key': (req) => {
      const result = onSet(req.key)
      if (result !== 'not-saved') status = result
      return result
    },
    'assist:clear-key': () => {
      status = 'not-set'
      return status
    }
  })
}

function keyField(): HTMLInputElement {
  return screen.getByLabelText('Anthropic API key') as HTMLInputElement
}

describe('KeySetupScreen', () => {
  it('calls only assist:status when it opens, and says no key is stored', async () => {
    const api = keyApi('not-set')
    renderWith(api, <KeySetupScreen />)
    expect(await screen.findByText('No key is stored on this PC.')).toBeInTheDocument()
    expect(channels(api)).toEqual(['assist:status'])
    expect(keyField().type).toBe('password')
  })

  it('saves the pasted key, empties the field, and never shows the key', async () => {
    const api = keyApi('not-set')
    const { container } = renderWith(api, <KeySetupScreen />)
    await screen.findByText('No key is stored on this PC.')
    fireEvent.change(keyField(), { target: { value: FAKE_KEY } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(keyField().value).toBe('')
    expect(await screen.findByText('A key is stored on this PC.')).toBeInTheDocument()
    expect(api.calls.find((call) => call.channel === 'assist:set-key')?.req).toEqual({ key: FAKE_KEY })
    expect(container.innerHTML).not.toContain(FAKE_KEY)
    expect(keyField().value).toBe('')
  })

  it('says the key was not saved when the status stays not-set', async () => {
    const api = keyApi('not-set', () => 'not-set')
    renderWith(api, <KeySetupScreen />)
    await screen.findByText('No key is stored on this PC.')
    fireEvent.change(keyField(), { target: { value: 'not a key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/That key was not saved/)).toBeInTheDocument()
  })

  it('says a refused new key was not saved and the old key is still stored', async () => {
    const api = keyApi('set', () => 'not-saved')
    renderWith(api, <KeySetupScreen />)
    await screen.findByText('A key is stored on this PC.')
    fireEvent.change(keyField(), { target: { value: 'bad key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('That key was not saved. The key stored before is still there.')).toBeInTheDocument()
    expect(screen.getByText('A key is stored on this PC.')).toBeInTheDocument()
    expect(keyField().value).toBe('')
  })

  it('says the key cannot be stored safely when encryption is unavailable and disables entry', async () => {
    const api = keyApi('encryption-unavailable', () => 'encryption-unavailable')
    renderWith(api, <KeySetupScreen />)
    expect(await screen.findByText(/can't store a key safely/)).toBeInTheDocument()
    expect(keyField()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('keeps the existing stored status when saving a replacement key rejects over IPC', async () => {
    const api = fakeApi({
      'assist:status': (): AssistStatus => ({ key: 'set', offer: 'hide' }),
      'assist:set-key': () => {
        throw new Error(`ipc failed ${FAKE_KEY}`)
      }
    })
    renderWith(api, <KeySetupScreen />)
    expect(await screen.findByText('A key is stored on this PC.')).toBeInTheDocument()
    fireEvent.change(keyField(), { target: { value: FAKE_KEY } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('That key was not saved. The key stored before is still there.')).toBeInTheDocument()
    expect(screen.getByText('A key is stored on this PC.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove key' })).not.toBeDisabled()
    expect(keyField().value).toBe('')
  })

  it('does nothing on Save with an empty field', async () => {
    const api = keyApi('not-set')
    renderWith(api, <KeySetupScreen />)
    await screen.findByText('No key is stored on this PC.')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(channels(api)).toEqual(['assist:status'])
  })

  it('removes the key', async () => {
    const api = keyApi('set')
    renderWith(api, <KeySetupScreen />)
    expect(await screen.findByText('A key is stored on this PC.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
    expect(await screen.findByText('No key is stored on this PC.')).toBeInTheDocument()
    expect(channels(api)).toContain('assist:clear-key')
  })
})

describe('NO_ANSWER_WORDS', () => {
  it('says there is no internet connection and nothing on her PC changed', () => {
    expect(NO_ANSWER_WORDS.offline.title).toBe('No internet connection')
    expect(NO_ANSWER_WORDS.offline.detail).toBe(
      'Check your internet connection and try again. Nothing on your PC was changed.'
    )
  })

  it('says an old summary is out of date without blaming a new check-up', () => {
    expect(NO_ANSWER_WORDS['preview-expired'].title).toBe('That summary is out of date')
    expect(NO_ANSWER_WORDS['preview-expired'].detail).toBe(
      'Make a fresh summary to send. Nothing was sent and nothing on your PC was changed.'
    )
  })
})

it('requires a fresh preview before sending a question to a different provider', async () => {
  const api = fakeApi({
    'assist:preview': (req) => ({
      id: req?.provider ?? 'claude',
      provider: req?.provider ?? 'claude',
      plan: 'ready',
      claudeAvailable: true,
      model: req?.provider === 'chatgpt' ? 'plan-model' : undefined,
      text: req?.question || PREVIEW_TEXT
    }),
    'assist:send': { status: 'answered', text: 'My best guess.' }
  })
  renderWith(api, <AskScreen />)
  const combobox = await screen.findByRole('combobox', { name: 'AI helper' })
  fireEvent.click(combobox)
  expect(screen.queryByRole('option', { name: /Muse/i })).toBeNull()
  fireEvent.click(screen.getByRole('option', { name: /ChatGPT/ }))
  // Switching provider triggers no IPC calls on its own.
  expect(channels(api)).toEqual(['assist:preview'])
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Why did it freeze?' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(screen.queryByTestId('assist-preview')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Review updated summary' }))
  expect(await screen.findByTestId('assist-preview')).toHaveTextContent('Why did it freeze?')
  expect(channels(api)).toEqual(['assist:preview', 'assist:preview'])
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByTestId('assist-answer')).toHaveTextContent('My best guess.')
  expect(api.calls.at(-1)?.req).toEqual({ previewId: 'chatgpt' })
})

describe('Provider selector accessibility and safety', () => {
  it('supports keyboard navigation, skips disabled providers, and avoids accidental actions', async () => {
    const disabledApi = fakeApi({
      'assist:preview': {
        id: 'preview-claude',
        provider: 'claude',
        plan: 'disconnected',
        claudeAvailable: true,
        text: PREVIEW_TEXT
      },
      'assist:send': { status: 'answered', text: 'Unused' }
    })
    renderWith(disabledApi, <AskScreen />)
    const lockedBox = await screen.findByRole('combobox', { name: 'AI helper' })
    expect(lockedBox).toHaveAttribute('aria-expanded', 'false')

    fireEvent.keyDown(lockedBox, { key: 'ArrowDown' })
    expect(lockedBox).toHaveAttribute('aria-expanded', 'true')
    const chatgptOption = screen.getByRole('option', { name: /ChatGPT/ })
    expect(chatgptOption).toHaveAttribute('aria-disabled', 'true')
    expect(chatgptOption.className).not.toMatch(/opacity-/)

    // Clicking disabled option does not switch or trigger an accidental action.
    fireEvent.click(chatgptOption)
    expect(lockedBox).toHaveAttribute('aria-expanded', 'true')
    expect(lockedBox).toHaveTextContent('Claude')
    expect(channels(disabledApi)).toEqual(['assist:preview'])

    // With both ChatGPT and Claude ready, keyboard navigation switches cleanly without sending.
    cleanup()
    const readyApi = fakeApi({
      'assist:preview': {
        id: 'preview-claude',
        provider: 'claude',
        plan: 'ready',
        claudeAvailable: true,
        text: PREVIEW_TEXT
      },
      'assist:send': { status: 'answered', text: 'Unused' }
    })
    renderWith(readyApi, <AskScreen />)
    const combobox = await screen.findByRole('combobox', { name: 'AI helper' })
    fireEvent.keyDown(combobox, { key: 'ArrowDown' })
    fireEvent.keyDown(combobox, { key: 'ArrowUp' })
    fireEvent.keyDown(combobox, { key: 'Enter' })
    expect(combobox).toHaveAttribute('aria-expanded', 'false')
    expect(combobox).toHaveTextContent('ChatGPT')

    // Switching did not send or call assist:plan.
    expect(channels(readyApi)).toEqual(['assist:preview'])
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(screen.queryByTestId('assist-preview')).toBeNull()

    // Open again and press Escape: closes without changing selection.
    fireEvent.keyDown(combobox, { key: ' ' })
    expect(combobox).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(combobox, { key: 'End' })
    fireEvent.keyDown(combobox, { key: 'Escape' })
    expect(combobox).toHaveAttribute('aria-expanded', 'false')
    expect(combobox).toHaveTextContent('ChatGPT')

    // Open again and press Tab: closes without changing selection so tab order stays natural.
    fireEvent.click(combobox)
    expect(combobox).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(combobox, { key: 'Tab' })
    expect(combobox).toHaveAttribute('aria-expanded', 'false')
    expect(combobox).toHaveTextContent('ChatGPT')
    expect(channels(readyApi)).toEqual(['assist:preview'])
  })

  it('closes the provider dropdown on outside click without changing provider', async () => {
    const api = fakeApi({
      'assist:preview': {
        id: 'preview-1',
        provider: 'claude',
        plan: 'ready',
        claudeAvailable: true,
        text: PREVIEW_TEXT
      }
    })
    renderWith(api, <AskScreen />)
    const combobox = await screen.findByRole('combobox', { name: 'AI helper' })
    fireEvent.click(combobox)
    expect(combobox).toHaveAttribute('aria-expanded', 'true')
    fireEvent.mouseDown(document.body)
    expect(combobox).toHaveAttribute('aria-expanded', 'false')
    expect(combobox).toHaveTextContent('Claude')
    expect(channels(api)).toEqual(['assist:preview'])
  })

  it('shows a calm alert when Manage usage fails from AskScreen', async () => {
    const api = fakeApi({
      'assist:preview': {
        id: 'plan-1',
        provider: 'chatgpt',
        plan: 'ready',
        model: 'gpt-plan',
        text: PREVIEW_TEXT
      },
      'assist:plan': 'failed'
    })
    renderWith(api, <AskScreen initialProvider="chatgpt" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Manage usage' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Visit ChatGPT and choose Settings → Usage/)
    expect(screen.getByTestId('assist-preview')).toBeInTheDocument()
  })
})

describe('AI helpers', () => {
  it('separates sign-in, plan permission and disconnect without showing key setup', async () => {
    const api = fakeApi({
      'assist:status': { key: 'set', offer: 'hide', plan: 'disconnected' },
      'assist:plan': action => action === 'connect' ? 'permission' : action === 'enable' ? 'ready' : 'disconnected'
    })
    renderWith(api, <ProvidersScreen />)
    const connect = await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
    expect(screen.getByText('Anthropic API')).toBeInTheDocument()
    expect(screen.queryByText(/Muse|Meta API/i)).toBeNull()
    expect(screen.getByText(/Local rendering/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(channels(api)).toEqual(['assist:status'])
    fireEvent.click(connect)
    fireEvent.click(await screen.findByRole('button', { name: 'Allow plan usage' }))
    expect(await screen.findByRole('button', { name: 'Ask ChatGPT' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByText('Signed out')).toBeInTheDocument()
    expect(api.calls.slice(1).map(call => call.req)).toEqual(['connect', 'enable', 'disconnect'])
  })

  it('offers cancellation while browser sign-in is pending', async () => {
    const api = fakeApi({
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'disconnected' },
      'assist:plan': action => action === 'connect' ? new Promise<never>(() => {}) : 'disconnected'
    })
    renderWith(api, <ProvidersScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel sign-in' }))
    expect(await screen.findByText('Signed out')).toBeInTheDocument()
    expect(api.calls.at(-1)?.req).toBe('cancel')
  })

  it('labels the reviewed plan and opens usage on limits without resending', async () => {
    const api = fakeApi({
      'assist:preview': { id: 'plan', provider: 'chatgpt', plan: 'ready', model: 'chosen-model', text: PREVIEW_TEXT },
      'assist:send': { status: 'no-answer', why: 'limit-reached' },
      'assist:plan': 'ready'
    })
    renderWith(api, <AskScreen initialProvider="chatgpt" />)
    expect(await screen.findByText(/Using ChatGPT plan · chosen-model/)).toBeInTheDocument()
    expect(screen.getByText(/ChatGPT \(OpenAI\)/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(NO_ANSWER_WORDS['limit-reached'].title)
    fireEvent.click(screen.getByRole('button', { name: 'Manage usage' }))
    await waitFor(() => expect(api.calls.at(-1)?.req).toBe('usage'))
    expect(channels(api)).toEqual(['assist:preview', 'assist:send', 'assist:plan'])
  })

  it('toggles expandable provider details smoothly without triggering IPC or exposing key inputs', async () => {
    const api = fakeApi({
      'assist:status': { key: 'set', offer: 'hide', plan: 'ready' }
    })
    const { container } = renderWith(api, <ProvidersScreen />)
    await screen.findByRole('button', { name: 'Ask ChatGPT' })
    expect(screen.getByText('2 helpers ready')).toBeInTheDocument()

    const planToggle = screen.getByRole('button', { name: 'Plan details & privacy' })
    const claudeToggle = screen.getByRole('button', { name: 'Claude details' })

    const planRegion = document.getElementById(planToggle.getAttribute('aria-controls') ?? '')
    const claudeRegion = document.getElementById(claudeToggle.getAttribute('aria-controls') ?? '')
    expect(planToggle).toHaveAttribute('aria-expanded', 'false')
    expect(planRegion).toHaveAttribute('data-open', 'false')
    expect(planRegion).toHaveAttribute('aria-hidden', 'true')
    expect(claudeToggle).toHaveAttribute('aria-expanded', 'false')
    expect(claudeRegion).toHaveAttribute('data-open', 'false')

    fireEvent.click(planToggle)
    fireEvent.click(claudeToggle)

    expect(screen.getByRole('button', { name: 'Hide plan details' })).toHaveAttribute('aria-expanded', 'true')
    expect(planRegion).toHaveAttribute('data-open', 'true')
    expect(planRegion).toHaveAttribute('aria-hidden', 'false')
    expect(screen.getByRole('button', { name: 'Hide Claude details' })).toHaveAttribute('aria-expanded', 'true')
    expect(claudeRegion).toHaveAttribute('data-open', 'true')

    // Never renders key input fields on AI helpers even when expanded.
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(container.querySelector('input[type="password"]')).toBeNull()
    expect(channels(api)).toEqual(['assist:status'])
  })

  it('shows clear status and error transitions for reauth_required, ineligible, local-only, and unavailable', async () => {
    const api = fakeApi({
      'assist:status': { key: 'encryption-unavailable', offer: 'hide', plan: 'reauth_required' },
      'assist:plan': (action) => (action === 'connect' ? 'ineligible' : 'local-only')
    })
    renderWith(api, <ProvidersScreen />)
    expect(await screen.findByText('Sign in again to reconnect')).toBeInTheDocument()
    expect(screen.getByText('Reconnect needed')).toBeInTheDocument()
    expect(screen.getByText('Optional · None ready')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Check that your account and workspace allow plan usage.'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(
      await screen.findByText('Signed out on this PC. Check ChatGPT settings to finish disconnecting.')
    ).toBeInTheDocument()
    expect(screen.getByText('Check ChatGPT')).toBeInTheDocument()
  })

  it('shows busy labels while disconnecting and opening usage, and shows an alert if status fails to load', async () => {
    let resolveDisconnect!: (value: 'disconnected') => void
    const api = fakeApi({
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'ready' },
      'assist:plan': (action) =>
        action === 'disconnect'
          ? new Promise<'disconnected'>((resolve) => {
              resolveDisconnect = resolve
            })
          : 'ready'
    })
    renderWith(api, <ProvidersScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    expect(screen.getByRole('button', { name: 'Disconnecting…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Ask ChatGPT' })).toBeDisabled()

    await act(async () => {
      resolveDisconnect('disconnected')
    })
    expect(await screen.findByText('Signed out')).toBeInTheDocument()

    cleanup()
    const failingApi = fakeApi({
      'assist:status': () => {
        throw new Error('ipc unavailable')
      }
    })
    renderWith(failingApi, <ProvidersScreen />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t read your connections. Reopen AI helpers to try again.'
    )
  })

  it('hides setup steps and consolidates live status once ChatGPT is ready', async () => {
    const api = fakeApi({
      'assist:status': { key: 'not-set', offer: 'hide', plan: 'disconnected' },
      'assist:plan': (action) => (action === 'connect' ? 'permission' : action === 'enable' ? 'ready' : 'disconnected')
    })
    renderWith(api, <ProvidersScreen />)
    await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
    expect(screen.getByRole('list', { name: 'ChatGPT setup steps' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Sign in with ChatGPT' }))
    await screen.findByRole('button', { name: 'Allow plan usage' })
    expect(screen.getByRole('list', { name: 'ChatGPT setup steps' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Allow plan usage' }))
    await screen.findByRole('button', { name: 'Ask ChatGPT' })
    expect(screen.queryByRole('list', { name: 'ChatGPT setup steps' })).toBeNull()
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('Connected · Plan usage enabled')
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })

  it('does not expose hidden key setup shortcuts when Claude is unavailable', async () => {
    for (const key of ['not-set', 'encryption-unavailable'] as const) {
      cleanup()
      const api = fakeApi({
        'assist:status': { key, offer: 'hide', plan: 'disconnected' }
      })
      const { container } = renderWith(api, <ProvidersScreen />)
      await screen.findByRole('button', { name: 'Sign in with ChatGPT' })
      fireEvent.click(screen.getByRole('button', { name: 'Claude details' }))
      const text = container.textContent ?? ''
      expect(text).not.toMatch(/ctrl\+shift\+k/i)
      expect(text).not.toMatch(/cmd\+shift\+k/i)
      expect(text).not.toMatch(/key setup/i)
    }
  })

  it('respects both prefers-reduced-motion and html[data-reduce-motion="true"] in scoped assist styles', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/assist/assist.css'), 'utf8')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain("html[data-reduce-motion='true'] .assist-scope")
    expect(css).toContain('.assist-scope .assist-collapse')
    expect(css).toContain('.assist-scope .assist-dropdown-panel')
  })
})
