import React from 'react'
import { Tooltip, Tag } from 'antd'
import { CheckCircleOutlined, WarningOutlined, CloseCircleOutlined } from '@ant-design/icons'

/**
 * Parses answer text containing [[VQ|score|quote_text|source_thread]] markers
 * and renders them as color-coded quote blocks inline with the rest of the text.
 *
 * Score colors:
 *   90+ = green  (verified exact/near-exact match)
 *   75+ = orange (good fuzzy match)
 *   <75 = red    (poor or no match)
 */

const VQ_PATTERN = /\[\[VQ\|(\d+)\|((?:[^\]|]|¦)*)\|((?:[^\]|]|¦)*)\]\]/g

function scoreColor(score) {
  if (score >= 90) return { bg: '#f6ffed', border: '#b7eb8f', text: '#389e0d', label: 'Verified' }
  if (score >= 75) return { bg: '#fff7e6', border: '#ffd591', text: '#d46b08', label: 'Close match' }
  return { bg: '#fff1f0', border: '#ffa39e', text: '#cf1322', label: 'Unverified' }
}

function ScoreIcon({ score }) {
  if (score >= 90) return <CheckCircleOutlined style={{ color: '#389e0d', marginRight: 4 }} />
  if (score >= 75) return <WarningOutlined style={{ color: '#d46b08', marginRight: 4 }} />
  return <CloseCircleOutlined style={{ color: '#cf1322', marginRight: 4 }} />
}

export default function VerifiedQuoteRenderer({ text }) {
  if (!text || typeof text !== 'string') return null

  // Check if there are any VQ markers
  if (!text.includes('[[VQ|')) {
    return <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: '1.6' }}>{text}</div>
  }

  // Split text into segments: plain text + VQ markers
  const parts = []
  let lastIndex = 0
  let match

  // Reset regex state
  const regex = new RegExp(VQ_PATTERN.source, 'g')
  while ((match = regex.exec(text)) !== null) {
    // Add plain text before this match
    if (match.index > lastIndex) {
      parts.push({ type: 'text', value: text.slice(lastIndex, match.index) })
    }

    const score = parseInt(match[1], 10)
    const quoteText = match[2].replace(/¦/g, '|')
    const sourceThread = match[3].replace(/¦/g, '|')

    parts.push({ type: 'quote', score, quoteText, sourceThread })
    lastIndex = match.index + match[0].length
  }

  // Add remaining text
  if (lastIndex < text.length) {
    parts.push({ type: 'text', value: text.slice(lastIndex) })
  }

  return (
    <div style={{ fontSize: 13, lineHeight: '1.6' }}>
      {parts.map((part, i) => {
        if (part.type === 'text') {
          return <span key={i} style={{ whiteSpace: 'pre-wrap' }}>{part.value}</span>
        }

        const { score, quoteText, sourceThread } = part
        const colors = scoreColor(score)

        return (
          <Tooltip
            key={i}
            title={
              <span>
                <ScoreIcon score={score} />
                Match score: {score}% — {colors.label}
                {sourceThread && <span> — Thread: {sourceThread}</span>}
              </span>
            }
          >
            <span
              style={{
                display: 'inline',
                background: colors.bg,
                border: `1px solid ${colors.border}`,
                borderRadius: 4,
                padding: '2px 6px',
                margin: '2px 0',
                fontSize: 12,
                lineHeight: '1.5',
                whiteSpace: 'pre-wrap',
              }}
            >
              <ScoreIcon score={score} />
              <em>"{quoteText}"</em>
              <Tag
                color={score >= 90 ? 'success' : score >= 75 ? 'warning' : 'error'}
                style={{ marginLeft: 6, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}
              >
                {score}%
              </Tag>
              {sourceThread && (
                <span style={{ fontSize: 10, color: '#888', marginLeft: 2 }}>[{sourceThread}]</span>
              )}
            </span>
          </Tooltip>
        )
      })}
    </div>
  )
}
