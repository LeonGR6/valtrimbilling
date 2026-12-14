import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Avatar,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Collapse,
  IconButton,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import SendRoundedIcon from '@mui/icons-material/SendRounded'
import StorageRoundedIcon from '@mui/icons-material/StorageRounded'

import { CatalogPageHeader } from '../../../components/common/CatalogPage'
import AssistantMarkdown from './AssistantMarkdown.jsx'
import { askBillingAssistant } from '../services/billingAssistantRepository.js'
import {
  EXAMPLE_QUESTIONS,
  MAX_QUESTION_CHARS,
  loadConversation,
  queriesLabel,
  questionMessage,
  rowsLabel,
  saveConversation,
} from '../services/billingAssistantRecord.js'

const storage = typeof window === 'undefined' ? null : window.sessionStorage
const COLUMN_SX = { width: '100%', maxWidth: 1000, mx: 'auto', px: { xs: 2, md: 3 } }

function AssistantAvatar() {
  return (
    <Avatar sx={{ width: 30, height: 30, bgcolor: 'primary.main', color: 'primary.contrastText', flexShrink: 0 }}>
      <AutoAwesomeRoundedIcon sx={{ fontSize: 17 }} />
    </Avatar>
  )
}

/** The queries behind an answer, closed until asked for: what each looked for, how many rows, and its SQL. */
function AnswerQueries({ queries }) {
  const [open, setOpen] = useState(false)
  if (!queries?.length) return null

  return (
    <Box sx={{ mt: 1 }}>
      <ButtonBase
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        sx={{ gap: 0.5, px: 0.75, py: 0.25, ml: -0.75, borderRadius: 1, color: 'text.secondary', fontSize: 12 }}
      >
        <StorageRoundedIcon sx={{ fontSize: 15 }} />
        How I found this · {queriesLabel(queries)}
        <ExpandMoreRoundedIcon
          sx={{ fontSize: 18, transition: 'transform 150ms', transform: open ? 'rotate(180deg)' : 'none' }}
        />
      </ButtonBase>
      <Collapse in={open} unmountOnExit>
        <Stack spacing={1} sx={{ mt: 1 }}>
          {queries.map((query, index) => (
            <Box key={index} sx={{ border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden' }}>
              <Stack
                direction="row"
                spacing={1}
                sx={{ px: 1.5, py: 0.75, bgcolor: 'action.hover', alignItems: 'baseline', justifyContent: 'space-between' }}
              >
                <Typography variant="caption" sx={{ fontWeight: 600 }}>{query.purpose}</Typography>
                <Typography
                  variant="caption"
                  color={query.error ? 'error' : 'text.secondary'}
                  noWrap
                  sx={{ flexShrink: 0 }}
                >
                  {rowsLabel(query)}
                </Typography>
              </Stack>
              <Box
                component="pre"
                sx={{ m: 0, px: 1.5, py: 1, fontSize: 12, fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
              >
                {query.sql}
              </Box>
              {query.error && (
                <Typography variant="caption" color="error" component="p" sx={{ px: 1.5, pb: 1 }}>
                  {query.error}
                </Typography>
              )}
            </Box>
          ))}
        </Stack>
      </Collapse>
    </Box>
  )
}

function Message({ message }) {
  if (message.role === 'user') {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Box
          sx={{
            maxWidth: '80%',
            px: 1.75,
            py: 1,
            borderRadius: 2.5,
            borderBottomRightRadius: 6,
            bgcolor: 'primary.main',
            color: 'primary.contrastText',
          }}
        >
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.6 }}>
            {message.content}
          </Typography>
        </Box>
      </Box>
    )
  }

  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <AssistantAvatar />
      <Box sx={{ flexGrow: 1, minWidth: 0, pt: 0.5 }}>
        <AssistantMarkdown>{message.content}</AssistantMarkdown>
        <AnswerQueries queries={message.queries} />
      </Box>
    </Stack>
  )
}

function Thinking({ startedAt }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000))

  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }} role="status" aria-live="polite">
      <AssistantAvatar />
      <CircularProgress size={16} thickness={5} />
      <Typography variant="body2" color="text.secondary">
        Reading the database{seconds >= 3 ? ` · ${seconds}s` : '…'}
      </Typography>
    </Stack>
  )
}

function Welcome({ onAsk, disabled }) {
  return (
    <Box sx={{ textAlign: 'center', py: { xs: 4, md: 8 } }}>
      <Avatar sx={{ width: 52, height: 52, mx: 'auto', mb: 2, bgcolor: 'primary.main' }}>
        <AutoAwesomeRoundedIcon />
      </Avatar>
      <Typography variant="h6" sx={{ fontWeight: 700 }}>What do you want to know?</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 3, maxWidth: 520, mx: 'auto' }}>
        Ask about Jobs, Lots, Packages, invoices and payments, Extra / Change Orders or the Calendar, in English or
        Spanish. The answer is read from the database.
      </Typography>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
          gap: 1,
          textAlign: 'left',
        }}
      >
        {EXAMPLE_QUESTIONS.map((example) => (
          <ButtonBase
            key={example}
            disabled={disabled}
            onClick={() => onAsk(example)}
            sx={{
              justifyContent: 'flex-start',
              textAlign: 'left',
              px: 1.75,
              py: 1.25,
              border: 1,
              borderColor: 'divider',
              borderRadius: 2,
              typography: 'body2',
              color: 'text.primary',
              '&:hover': { bgcolor: 'action.hover', borderColor: 'primary.main' },
            }}
          >
            {example}
          </ButtonBase>
        ))}
      </Box>
    </Box>
  )
}

export default function BillingAssistant() {
  const [messages, setMessages] = useState(() => loadConversation(storage))
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(null)
  const [error, setError] = useState(null)
  const endRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => { saveConversation(storage, messages) }, [messages])
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, pending, error])

  const ask = async (conversation) => {
    setError(null)
    setPending({ startedAt: Date.now() })
    try {
      const answer = await askBillingAssistant(conversation)
      setMessages([...conversation, answer])
    } catch (askError) {
      setError(askError.message || 'The assistant could not answer. Try again.')
    } finally {
      setPending(null)
      window.setTimeout(() => inputRef.current?.focus(), 0)
    }
  }

  const send = (text) => {
    const question = questionMessage(text)
    if (!question.content || pending) return
    const conversation = [...messages, question]
    setMessages(conversation)
    setDraft('')
    ask(conversation)
  }

  // A failed question is still the last message: asking again sends it once more.
  const retry = () => {
    if (pending || messages.at(-1)?.role !== 'user') return
    ask(messages)
  }

  const restart = () => {
    if (pending) return
    setMessages([])
    setError(null)
    setDraft('')
    inputRef.current?.focus()
  }

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      send(draft)
    }
  }

  const canRetry = Boolean(error) && messages.at(-1)?.role === 'user'

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <CatalogPageHeader
        title="Valtrim Billing Assistant"
        subtitle="Ask questions about the business; the answers are read from the database with your permissions."
        actions={(
          <Button
            variant="outlined"
            startIcon={<RestartAltRoundedIcon />}
            onClick={restart}
            disabled={Boolean(pending) || messages.length === 0}
          >
            New conversation
          </Button>
        )}
      />

      <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto', py: 3 }}>
        <Stack spacing={3} sx={COLUMN_SX}>
          {messages.length === 0 && !pending && <Welcome onAsk={send} disabled={Boolean(pending)} />}
          {messages.map((message) => <Message key={message.id} message={message} />)}
          {pending && <Thinking startedAt={pending.startedAt} />}
          {error && (
            <Alert
              severity="error"
              action={canRetry && (
                <Button color="inherit" size="small" onClick={retry}>Try again</Button>
              )}
            >
              {error}
            </Alert>
          )}
          <Box ref={endRef} />
        </Stack>
      </Box>

      <Box sx={{ borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', py: 1.5 }}>
        <Box sx={COLUMN_SX}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-end' }}>
            <TextField
              inputRef={inputRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value.slice(0, MAX_QUESTION_CHARS))}
              onKeyDown={handleKeyDown}
              placeholder="Ask about Jobs, Packages, payments, Change Orders…"
              aria-label="Question for the assistant"
              multiline
              maxRows={6}
              fullWidth
              size="small"
              autoFocus
              disabled={Boolean(pending)}
            />
            <Tooltip title="Send (Enter)">
              <span>
                <IconButton
                  color="primary"
                  aria-label="Send question"
                  onClick={() => send(draft)}
                  disabled={Boolean(pending) || !draft.trim()}
                  sx={{ mb: 0.25 }}
                >
                  <SendRoundedIcon />
                </IconButton>
              </span>
            </Tooltip>
          </Stack>
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.75 }}>
            The assistant can be wrong: check important figures in their own screen before acting on them.
            Shift + Enter for a new line.
          </Typography>
        </Box>
      </Box>
    </Box>
  )
}
