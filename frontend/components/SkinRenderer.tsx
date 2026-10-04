'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ChevronDown } from 'lucide-react'
import { MergedSkinConfig } from '../types/skinConfig'
import { WIDGET_LANGUAGES, getWidgetTranslations } from '@/lib/widgetTranslations'
import DynamicButton from './DynamicComponents/DynamicButton'
import DynamicWindow from './DynamicComponents/DynamicWindow'
import DynamicHeader from './DynamicComponents/DynamicHeader'
import DynamicMessages from './DynamicComponents/DynamicMessages'
import DynamicInput from './DynamicComponents/DynamicInput'
import DynamicQuickReplies from './DynamicComponents/DynamicQuickReplies'

/** Gap between launcher and chat window (px) */
const LAUNCHER_GAP_PX = 12
const LAUNCHER_SIZE_PX = { small: 48, medium: 56, large: 64 } as const

/** Symmetric scale; opacity lags on open and reaches 1 when fully expanded */
const CHAT_EASE = [0.16, 1, 0.3, 1] as const
const CHAT_DURATION = 0.34

const chatWindowVariants = {
  hidden: { scale: 0, opacity: 0 },
  visible: {
    scale: 1,
    opacity: 1,
    transition: {
      scale: { duration: CHAT_DURATION, ease: CHAT_EASE },
      opacity: { duration: 0.22, ease: CHAT_EASE, delay: 0.14 },
    },
  },
  exit: {
    scale: 0,
    opacity: 0,
    transition: { duration: CHAT_DURATION, ease: CHAT_EASE },
  },
}

function getLauncherLayout(config: MergedSkinConfig) {
  const buttonConfig = config.components?.button || {}
  const position = buttonConfig.position || 'bottom-right'
  const sizeKey = (buttonConfig.size || 'large') as keyof typeof LAUNCHER_SIZE_PX
  const launcherHeight = LAUNCHER_SIZE_PX[sizeKey] ?? LAUNCHER_SIZE_PX.large
  const isTop = position.startsWith('top')
  const isLeft = position.endsWith('left')
  const transformOrigin = isTop
    ? (isLeft ? 'top left' : 'top right')
    : (isLeft ? 'bottom left' : 'bottom right')
  const alignItems = isLeft ? 'items-start' : 'items-end'
  const offset = launcherHeight + LAUNCHER_GAP_PX
  const windowAnchor: React.CSSProperties = isTop
    ? { top: offset, ...(isLeft ? { left: 0 } : { right: 0 }) }
    : { bottom: offset, ...(isLeft ? { left: 0 } : { right: 0 }) }
  return { position, launcherHeight, isTop, transformOrigin, alignItems, windowAnchor, offset }
}

interface MediaItem {
  id: number
  media_type: 'image' | 'video'
  s3_url: string
  presigned_url?: string
  file_name: string
  content_type: string
  file_size: number
}

interface Message {
  id: string
  type: 'user' | 'bot'
  content: string
  timestamp: Date
  media?: MediaItem[]
  buttons?: Array<{ id: string; label: string; url: string; openInNewTab: boolean }>
}

interface OnMessageContext {
  onChunk: (chunk: string) => void
  signal?: AbortSignal
}

export interface SkinRendererProps {
  config: MergedSkinConfig
  apiUrl: string
  treeId: number | null
  userId?: string | null
  useMemory?: boolean
  /** Selected language code (e.g. "es"). When null and requireLanguageSelection, picker is shown first. */
  language?: string | null
  /** Called when user selects a language in the picker */
  onLanguageSelect?: (lang: string) => void
  /** When true, user must select a language before the conversation starts (picker shown first) */
  requireLanguageSelection?: boolean
  /** Custom send handler. If returns string or { content, media? }, that is added as the bot reply. When provided, treeId can be null (e.g. playground with v2 agent chat). Use ctx.onChunk for streaming. */
  onMessage?: (message: string, ctx?: OnMessageContext) => Promise<string | { content: string; media?: MediaItem[] } | void>
  /** When provided, called with the current messages after each update (so parent can build history for API). */
  onMessagesChange?: (messages: Message[]) => void
  initialMessages?: Message[]
  sessionId?: string | null
  /** When true, only the chat window is shown (no floating button). For embed/preview. */
  previewMode?: boolean
  /** When true with previewMode, parent renders the launcher button; window starts closed unless `open` is set. */
  hideLauncher?: boolean
  /** Controlled open state (e.g. live preview with external launcher). */
  open?: boolean
  /** Called when the user opens or closes the chat window. */
  onOpenChange?: (open: boolean) => void
  /** When in previewMode (embed), called when user clicks close so the host can hide the panel and show the launcher. */
  onEmbedClose?: () => void
  availableActions?: {
    customButtons: Array<{
      id: string
      name: string
      triggerInstructions: string
      buttons: Array<{ id: string; label: string; url: string; openInNewTab: boolean }>
    }>
    customActions: Array<{
      id: string
      name: string
      actionFunctionName: string
      triggerInstructions: string
      executionMode: 'server_side' | 'client_side' | string
      inputFields: Array<{ name: string; description: string; required: boolean; type: string }>
    }>
  }
}

export default function SkinRenderer({
  config,
  apiUrl,
  treeId,
  userId,
  useMemory = true,
  language = null,
  onLanguageSelect,
  requireLanguageSelection = false,
  onMessage,
  onMessagesChange,
  initialMessages = [],
  sessionId: initialSessionId = null,
  previewMode = false,
  hideLauncher = false,
  open: openProp,
  onOpenChange,
  onEmbedClose,
  availableActions = { customButtons: [], customActions: [] },
}: SkinRendererProps) {
  const isControlled = openProp !== undefined
  const [internalOpen, setInternalOpen] = useState(
    isControlled ? false : (previewMode && hideLauncher)
  )
  const isOpen = isControlled ? openProp : internalOpen

  const setOpen = useCallback((next: boolean) => {
    if (!isControlled) setInternalOpen(next)
    onOpenChange?.(next)
  }, [isControlled, onOpenChange])
  const [isMinimized, setIsMinimized] = useState(false)
  const [messages, setMessages] = useState<Message[]>(initialMessages)

  const addMessage = (
    type: 'user' | 'bot',
    content: string,
    media?: MediaItem[],
    buttons?: Array<{ id: string; label: string; url: string; openInNewTab: boolean }>
  ) => {
    const newMessage: Message = {
      id: `${Date.now()}_${Math.random()}`,
      type,
      content,
      timestamp: new Date(),
      media,
      buttons,
    }
    setMessages(prev => [...prev, newMessage])
  }

  const resolveButtonsPayload = (rawContent: string): {
    buttons: Array<{ id: string; label: string; url: string; openInNewTab: boolean }>
    cleanedContent: string
  } | null => {
    const parseDirective = (candidate: string) => {
      try {
        const parsed = JSON.parse(candidate) as { type?: string; actionId?: string; buttons?: Array<{ id?: string; label?: string }> }
        if (parsed.type !== 'buttons' || !parsed.actionId) return null
        const action = availableActions.customButtons.find((item) => item.id === parsed.actionId)
        if (!action) return null
        if (!Array.isArray(parsed.buttons) || parsed.buttons.length === 0) {
          return action.buttons
        }
        const allowedIds = new Set(parsed.buttons.map((button) => button.id).filter(Boolean) as string[])
        const mapped = action.buttons.filter((button) => allowedIds.has(button.id))
        return mapped.length > 0 ? mapped : action.buttons
      } catch {
        return null
      }
    }

    // 1) Full message is directive JSON.
    const fullMatch = parseDirective(rawContent.trim())
    if (fullMatch) {
      return { buttons: fullMatch, cleanedContent: '' }
    }

    // 2) Last non-empty line is directive JSON (common "text + JSON" shape).
    const lines = rawContent.split('\n')
    const nonEmptyLines = lines.filter((line) => line.trim())
    if (nonEmptyLines.length > 0) {
      const lastLine = nonEmptyLines[nonEmptyLines.length - 1].trim()
      const lineMatch = parseDirective(lastLine)
      if (lineMatch) {
        const idx = rawContent.lastIndexOf(lastLine)
        const cleaned = idx >= 0 ? rawContent.slice(0, idx).trim() : rawContent.trim()
        return { buttons: lineMatch, cleanedContent: cleaned }
      }
    }

    // 3) Embedded JSON object anywhere in content.
    const start = rawContent.indexOf('{"type":"buttons"')
    if (start >= 0) {
      let depth = 0
      let end = -1
      for (let i = start; i < rawContent.length; i += 1) {
        const ch = rawContent[i]
        if (ch === '{') depth += 1
        if (ch === '}') {
          depth -= 1
          if (depth === 0) {
            end = i
            break
          }
        }
      }
      if (end > start) {
        const candidate = rawContent.slice(start, end + 1)
        const embeddedMatch = parseDirective(candidate)
        if (embeddedMatch) {
          const cleaned = `${rawContent.slice(0, start)}${rawContent.slice(end + 1)}`.trim()
          return { buttons: embeddedMatch, cleanedContent: cleaned }
        }
      }
    }

    return null
  }

  const getStreamingDisplayContent = (rawContent: string): string => {
    const directiveStart = rawContent.indexOf('{"type":"buttons"')
    if (directiveStart >= 0) {
      return rawContent.slice(0, directiveStart).trimEnd()
    }

    // Hide a trailing JSON line while it is still streaming to avoid flicker.
    const lines = rawContent.split('\n')
    if (lines.length > 1) {
      const lastLine = lines[lines.length - 1]
      if (lastLine.trimStart().startsWith('{')) {
        return lines.slice(0, -1).join('\n').trimEnd()
      }
    }

    return rawContent
  }

  useEffect(() => {
    onMessagesChange?.(messages)
  }, [messages, onMessagesChange])
  const [inputValue, setInputValue] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId)
  const [quickReplies, setQuickReplies] = useState<string[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const prevMessageCountRef = useRef(0)
  const activeRequestIdRef = useRef(0)
  const activeAbortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const initializingRef = useRef(false)
  const [showJumpToBottom, setShowJumpToBottom] = useState(false)

  const checkAtBottom = (el: HTMLElement | null) => {
    if (!el) return true
    const { scrollTop, scrollHeight, clientHeight } = el
    const threshold = 80
    return scrollHeight - clientHeight - scrollTop <= threshold
  }

  const handleScroll = useCallback(() => {
    if (scrollContainerRef.current) {
      const atBottom = checkAtBottom(scrollContainerRef.current)
      atBottomRef.current = atBottom
      setShowJumpToBottom(!atBottom)
    }
  }, [])

  const buttonConfig = config.components?.button || {}
  const position = buttonConfig.position || 'bottom-right'

  const positionClasses = {
    'bottom-right': 'bottom-4 right-4',
    'bottom-left': 'bottom-4 left-4',
    'top-right': 'top-4 right-4',
    'top-left': 'top-4 left-4',
  }

  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus()
    }
  }, [isOpen])

  // Auto-scroll: smooth when a new message is added, instant when streaming content updates
  useEffect(() => {
    const isNewMessage = messages.length > prevMessageCountRef.current
    prevMessageCountRef.current = messages.length
    if (atBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: isNewMessage ? 'smooth' : 'auto', block: 'end' })
      setShowJumpToBottom(false)
    } else if (messages.length > 0) {
      setShowJumpToBottom(true)
    }
  }, [messages])

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort()
    }
  }, [])

  // When onLanguageSelect is provided, only start conversation after user selects a language
  const hasLanguagePicker = typeof onLanguageSelect === 'function'
  const canStartConversation = !hasLanguagePicker || !!language
  useEffect(() => {
    if (!isOpen || messages.length > 0 || isLoading) return
    if (!canStartConversation) return // Must choose language first
    if (treeId) {
      if (initializingRef.current) return // Prevent double call (e.g. React Strict Mode)
      initializingRef.current = true
      initializeConversation()
    } else if (!previewMode) {
      addMessage('bot', config.states?.error?.message || "Sorry, no chatbot is configured. Please contact support.")
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, language, canStartConversation])

  const initializeConversation = async (languageOverride?: string) => {
    if (!treeId) {
      addMessage('bot', "Sorry, no chatbot is configured for this website. Please contact support.")
      return
    }
    const langToUse = languageOverride ?? language
    try {
      setIsLoading(true)
      const response = await fetch(`${apiUrl}/chat/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tree_id: treeId,
          user_message: '__START__',
          session_id: null,
          user_id: userId || null,
          use_memory: useMemory,
          ...(langToUse ? { language: langToUse } : {})
        })
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        throw new Error(`API error: ${response.status} ${JSON.stringify(errorData)}`)
      }

      const data = await response.json()
      setSessionId(data.session_id)

      if (data.bot_response) {
        addMessage('bot', data.bot_response, data.media)
        if (data.options && data.options.length > 0) {
          setQuickReplies(data.options)
        }
      } else {
        addMessage('bot', "Sorry, I received an empty response. Please try again.")
      }
    } catch (error) {
      console.error('Error initializing conversation:', error)
      addMessage('bot', config.states?.error?.message || "Sorry, I'm having trouble connecting. Please try again.")
    } finally {
      setIsLoading(false)
      initializingRef.current = false
    }
  }

  const sendMessage = async (message: string) => {
    if (!message.trim()) return
    if (!treeId && !onMessage) return

    const userMessage = message.trim()
    if (isLoading) {
      activeAbortRef.current?.abort()
    }
    const requestId = activeRequestIdRef.current + 1
    activeRequestIdRef.current = requestId
    const abortController = new AbortController()
    activeAbortRef.current = abortController
    atBottomRef.current = true
    setShowJumpToBottom(false)
    addMessage('user', userMessage)
    setInputValue('')
    setQuickReplies([])
    setIsLoading(true)

    try {
      if (onMessage) {
        let streamedRaw = ''
        const onChunk = (chunk: string) => {
          if (activeRequestIdRef.current !== requestId) return
          streamedRaw += chunk
          const displayContent = getStreamingDisplayContent(streamedRaw)
          setMessages(prev => {
            const p = [...prev]
            const last = p[p.length - 1]
            if (!last || last.type !== 'bot') {
              if (!displayContent.trim()) return p
              p.push({
                id: `${Date.now()}_${Math.random()}`,
                type: 'bot',
                content: displayContent,
                timestamp: new Date(),
              })
              return p
            }
            p[p.length - 1] = { ...last, content: displayContent }
            return p
          })
        }
        const result = await onMessage(userMessage, { onChunk, signal: abortController.signal })
        if (activeRequestIdRef.current !== requestId) return
        setMessages(prev => {
          const p = [...prev]
          const last = p[p.length - 1]
          const hasBotTail = !!last && last.type === 'bot'
          if (typeof result === 'string' && result.trim()) {
            const parsedButtons = resolveButtonsPayload(result.trim())
            if (hasBotTail) {
              p[p.length - 1] = {
                ...last,
                content: parsedButtons ? parsedButtons.cleanedContent : result.trim(),
                buttons: parsedButtons?.buttons ?? undefined,
              }
            } else {
              p.push({
                id: `${Date.now()}_${Math.random()}`,
                type: 'bot',
                content: parsedButtons ? parsedButtons.cleanedContent : result.trim(),
                timestamp: new Date(),
                buttons: parsedButtons?.buttons ?? undefined,
              })
            }
          } else if (result && typeof result === 'object' && typeof (result as { content?: string }).content === 'string') {
            const { content, media } = result as { content: string; media?: MediaItem[] }
            const normalized = content.trim()
            const parsedButtons = resolveButtonsPayload(normalized)
            if (hasBotTail) {
              p[p.length - 1] = {
                ...last,
                content: parsedButtons ? parsedButtons.cleanedContent : normalized,
                media,
                buttons: parsedButtons?.buttons ?? undefined,
              }
            } else if (normalized || (media && media.length > 0)) {
              p.push({
                id: `${Date.now()}_${Math.random()}`,
                type: 'bot',
                content: parsedButtons ? parsedButtons.cleanedContent : normalized,
                timestamp: new Date(),
                media,
                buttons: parsedButtons?.buttons ?? undefined,
              })
            }
          }
          return p
        })
      } else {
        const response = await fetch(`${apiUrl}/chat/message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortController.signal,
          body: JSON.stringify({
            tree_id: treeId,
            user_message: userMessage,
            session_id: sessionId,
            user_id: userId || null,
            use_memory: useMemory,
            ...(language ? { language } : {})
          })
        })

        const data = await response.json()
        
        if (!sessionId) {
          setSessionId(data.session_id)
        }

        if (data.bot_response) {
          addMessage('bot', data.bot_response, data.media)
          
          if (data.options && data.options.length > 0) {
            setQuickReplies(data.options)
          }
        }
      }
    } catch (error) {
      if (abortController.signal.aborted) return
      console.error('Error sending message:', error)
      addMessage('bot', config.states?.error?.message || "Sorry, I'm having trouble. Please try again.")
    } finally {
      if (activeRequestIdRef.current === requestId) {
        setIsLoading(false)
        if (activeAbortRef.current === abortController) {
          activeAbortRef.current = null
        }
      }
    }
  }

  const handleSubmit = () => {
    if (inputValue.trim()) {
      sendMessage(inputValue)
    }
  }

  const handleQuickReply = (reply: string) => {
    sendMessage(reply)
  }

  const handleClose = () => {
    setOpen(false)
    setIsMinimized(false)
    setSettingsOpen(false)
    if (previewMode && onEmbedClose) onEmbedClose()
  }

  // Show error message if no treeId and no custom onMessage (skip in preview mode – use initialMessages only)
  if (!treeId && !onMessage && !previewMode) {
    const errorLayout = getLauncherLayout(config)
    const { isTop: errorIsTop, alignItems: errorAlign, transformOrigin: errorOrigin, windowAnchor: errorAnchor } = errorLayout
    const errorShellJustify = errorIsTop ? 'justify-start' : 'justify-end'

    const errorWindow = (
      <AnimatePresence>
        {isOpen && (
          <motion.div
            key="chat-window-error"
            className="absolute z-10 flex flex-col will-change-transform"
            style={{ transformOrigin: errorOrigin, ...errorAnchor }}
            variants={chatWindowVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <DynamicWindow config={config} isMinimized={isMinimized}>
              <DynamicHeader
                config={config}
                isMinimized={isMinimized}
                onMinimize={() => {}}
                onClose={handleClose}
              />
              {!isMinimized && (
                <div className="flex-1 p-4 flex items-center justify-center">
                  <div className="text-center text-gray-500">
                    <p className="text-sm">
                      {config.states?.error?.message || "No chatbot is configured for this website."}
                    </p>
                    <p className="text-xs mt-2 text-gray-400">
                      Please contact support or check the configuration.
                    </p>
                  </div>
                </div>
              )}
            </DynamicWindow>
          </motion.div>
        )}
      </AnimatePresence>
    )

    const errorLauncher = (
      <div className="relative z-20 shrink-0">
        <DynamicButton
          config={config}
          isOpen={isOpen}
          onClick={() => (isOpen ? handleClose() : setOpen(true))}
        />
      </div>
    )

    return (
      <div className={`fixed z-50 ${positionClasses[position]}`}>
        <div className={`relative flex flex-col ${errorShellJustify} ${errorAlign}`}>
          {errorIsTop ? (
            <>{errorLauncher}{errorWindow}</>
          ) : (
            <>{errorWindow}{errorLauncher}</>
          )}
        </div>
      </div>
    )
  }

  const layout = getLauncherLayout(config)
  const { isTop, alignItems, transformOrigin, windowAnchor, offset } = layout
  const showLauncher = !hideLauncher
  const shellJustify = isTop ? 'justify-start' : 'justify-end'

  const chatWindowInner = (
        <DynamicWindow config={config} isMinimized={isMinimized} fillContainer={previewMode}>
          <DynamicHeader
            config={config}
            isMinimized={isMinimized}
            onMinimize={() => {}}
            onClose={handleClose}
            showSettings={!previewMode && !!(language && typeof onLanguageSelect === 'function')}
            onSettingsClick={() => setSettingsOpen(true)}
          />

          {!isMinimized && (
            <>
              {settingsOpen && language && typeof onLanguageSelect === 'function' ? (
                <div
                  className="flex-1 overflow-y-auto p-4 min-h-0"
                  style={{ backgroundColor: config.theme?.backgroundColor || '#ffffff' }}
                >
                  <div className="flex items-center gap-2 mb-4">
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(false)}
                      className="p-1.5 rounded-lg hover:bg-gray-100 flex items-center gap-1 text-sm font-medium"
                      style={{ color: config.theme?.textColor || '#1f2937' }}
                    >
                      <span className="text-lg leading-none">←</span>
                      Back
                    </button>
                  </div>
                  <p className="text-sm font-semibold mb-2" style={{ color: config.theme?.textColor || '#1f2937' }}>
                    {getWidgetTranslations(language).chooseLanguage}
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {WIDGET_LANGUAGES.map(({ code, name }) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => {
                          const isNewLanguage = code !== language
                          onLanguageSelect(code)
                          setSettingsOpen(false)
                          if (isNewLanguage) {
                            setMessages([])
                            setQuickReplies([])
                            setSessionId(null)
                            initializingRef.current = false
                            if (treeId) initializeConversation(code)
                          }
                        }}
                        className="px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left"
                        style={{
                          backgroundColor: code === language ? (config.theme?.primaryColor || '#6366f1') : undefined,
                          color: code === language ? 'white' : (config.theme?.textColor || '#1f2937'),
                          border: code === language ? 'none' : `1px solid ${config.theme?.borderColor || '#e5e7eb'}`,
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (!language && typeof onLanguageSelect === 'function') ? (
                <div
                  className="flex-1 overflow-y-auto p-6 flex flex-col items-center justify-center min-h-[280px]"
                  style={{ backgroundColor: config.theme?.backgroundColor || '#ffffff' }}
                  data-conciara="language-picker"
                >
                  <p className="text-base font-semibold mb-1" style={{ color: config.theme?.textColor || '#1f2937' }}>
                    {getWidgetTranslations('en').chooseLanguage}
                  </p>
                  <p className="text-sm text-gray-500 mb-5">
                    Select a language to continue
                  </p>
                  <div className="grid grid-cols-2 gap-2 w-full max-w-xs">
                    {WIDGET_LANGUAGES.map(({ code, name }) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => onLanguageSelect(code)}
                        className="px-4 py-2.5 rounded-lg text-sm font-medium transition-colors hover:opacity-90 text-white"
                        style={{ backgroundColor: config.theme?.primaryColor || '#6366f1' }}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  <div className="relative flex-1 min-h-0">
                    <div
                      ref={scrollContainerRef}
                      className="h-full min-h-0 overflow-y-auto flex flex-col"
                      onScroll={handleScroll}
                    >
                      <DynamicMessages
                        config={config}
                        messages={messages}
                        isLoading={isLoading}
                      />
                      <div ref={messagesEndRef} />
                    </div>
                    {showJumpToBottom && (
                      <button
                        type="button"
                        onClick={() => {
                          atBottomRef.current = true
                          setShowJumpToBottom(false)
                          messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
                        }}
                        aria-label="Jump to latest"
                        title="Jump to latest"
                        className="absolute bottom-3 right-3 z-10 rounded-full p-2 shadow-md border bg-white/95 hover:bg-white"
                        style={{
                          color: config.theme?.textColor || '#1f2937',
                          borderColor: config.theme?.borderColor || '#e5e7eb',
                        }}
                      >
                        <ChevronDown className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <DynamicQuickReplies
                    config={config}
                    replies={quickReplies}
                    onReply={handleQuickReply}
                  />

                  <DynamicInput
                    config={config}
                    value={inputValue}
                    onChange={setInputValue}
                    onSubmit={handleSubmit}
                    isLoading={isLoading}
                    inputRef={inputRef}
                  />
                </>
              )}
            </>
          )}
        </DynamicWindow>
  )

  // Embed iframe: full-bleed chat panel (launcher lives in embed.js on the host page)
  if (previewMode && hideLauncher) {
    return (
      <div className="relative flex h-full w-full min-h-0 flex-col">
        {chatWindowInner}
      </div>
    )
  }

  const chatWindow = (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="chat-window"
          variants={chatWindowVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className={`absolute z-10 flex flex-col will-change-transform ${previewMode ? 'w-full min-h-0' : ''}`}
          style={{
            transformOrigin,
            ...windowAnchor,
            ...(previewMode
              ? {
                  height: `calc(100% - ${offset}px)`,
                  maxHeight: `calc(100% - ${offset}px)`,
                }
              : {}),
          }}
        >
          {chatWindowInner}
        </motion.div>
      )}
    </AnimatePresence>
  )

  const launcherButton = showLauncher ? (
    <div className="relative z-20 shrink-0">
      <DynamicButton
        config={config}
        isOpen={isOpen}
        onClick={() => (isOpen ? handleClose() : setOpen(true))}
      />
    </div>
  ) : null

  const widgetShell = (
    <div className={`relative flex flex-col ${shellJustify} ${alignItems} ${previewMode ? 'h-full w-full' : ''}`}>
      {isTop ? (
        <>
          {launcherButton}
          {chatWindow}
        </>
      ) : (
        <>
          {chatWindow}
          {launcherButton}
        </>
      )}
    </div>
  )

  if (previewMode) {
    return widgetShell
  }

  return (
    <div className={`fixed z-50 ${positionClasses[position]}`}>
      {widgetShell}
    </div>
  )
}

