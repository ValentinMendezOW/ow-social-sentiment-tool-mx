import { useEffect, useState } from 'react'
import { Card, Table, Tag, Input, Select, Space, Spin, Modal, Descriptions, Badge, Tooltip, Progress, Button } from 'antd'
import { RedditOutlined, GlobalOutlined, LinkOutlined, InfoCircleOutlined, DownloadOutlined } from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import { filtersToParams } from '../utils/filterParams'

const SENTIMENT_COLORS = { positive: 'green', negative: 'red', neutral: 'default', mixed: 'orange' }
const SOURCE_ICONS = { reddit: <RedditOutlined />, news: <GlobalOutlined /> }

export default function Posts() {
  const { filters, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState({ total: 0, posts: [] })
  const [page, setPage] = useState(1)
  const [sentimentFilter, setSentimentFilter] = useState(null)
  const [detail, setDetail] = useState(null)
  const [exporting, setExporting] = useState(false)
  const pageSize = 20

  const load = () => {
    if (!projectId) return
    setLoading(true)
    const p = { page, page_size: pageSize, project_id: projectId, ...filtersToParams(filters) }
    if (sentimentFilter) p.sentiment = sentimentFilter

    api.get('/posts', { params: p }).then(r => {
      setData(r.data)
      setLoading(false)
    }).catch(() => setLoading(false))
  }

  useEffect(() => { load() }, [page, filters.keyword, filters.source, filters.dateRange, sentimentFilter, projectId])

  const exportAll = async () => {
    setExporting(true)
    try {
      const allPosts = []
      let pg = 1
      const batchSize = 100
      while (true) {
        const p = { page: pg, page_size: batchSize, project_id: projectId, ...filtersToParams(filters) }
        if (sentimentFilter) p.sentiment = sentimentFilter
        const r = await api.get('/posts', { params: p })
        const posts = r.data?.posts || []
        allPosts.push(...posts)
        if (allPosts.length >= (r.data?.total || 0) || posts.length < batchSize) break
        pg++
      }
      const headers = ['id', 'title', 'subreddit', 'source_type', 'sentiment', 'score', 'num_comments', 'date', 'author', 'source_url']
      const rows = allPosts.map(p => headers.map(h => {
        if (h === 'sentiment') return p.sentiment?.label || ''
        if (h === 'date') return p.source_created_date || ''
        return String(p[h] ?? '').replace(/"/g, '""')
      }))
      const csv = [headers.join(','), ...rows.map(r => r.map(c => `"${c}"`).join(','))].join('\n')
      const blob = new Blob([csv], { type: 'text/csv' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = `posts_export_${new Date().toISOString().slice(0, 10)}.csv`; a.click()
      URL.revokeObjectURL(url)
    } catch { /* ignore */ }
    setExporting(false)
  }

  const showDetail = (postId) => {
    api.get(`/posts/${postId}`, { params: { project_id: projectId } })
      .then(r => setDetail(r.data))
      .catch(() => {})
  }

  const columns = [
    {
      title: 'Source', dataIndex: 'source_type', width: 70, align: 'center',
      render: v => <span style={{ fontSize: 18 }}>{SOURCE_ICONS[v] || <LinkOutlined />}</span>,
    },
    {
      title: 'Title', dataIndex: 'title', ellipsis: true,
      render: (t, r) => (
        <a onClick={() => showDetail(r.id)} style={{ cursor: 'pointer' }}>
          {t || r.snippet?.slice(0, 80) || '(no title)'}
        </a>
      ),
    },
    {
      title: 'Subreddit', dataIndex: 'subreddit', width: 150,
      render: v => v ? <Tag>r/{v}</Tag> : '—',
    },
    {
      title: 'Sentiment', dataIndex: 'sentiment', width: 110, align: 'center',
      render: s => s ? <Tag color={SENTIMENT_COLORS[s.label]}>{s.label}</Tag> : <Tag>—</Tag>,
    },
    {
      title: 'Intent', dataIndex: 'sentiment', width: 90, align: 'center',
      render: s => s?.intent ? <Tag color="blue">{s.intent}</Tag> : '—',
    },
    {
      title: 'Score', dataIndex: 'score', width: 70, align: 'right',
      sorter: (a, b) => (a.score || 0) - (b.score || 0),
    },
    {
      title: 'Comments', dataIndex: 'num_comments', width: 90, align: 'right',
    },
    {
      title: 'Date', dataIndex: 'source_created_date', width: 120,
      render: v => v ? v.split('T')[0] : '—',
    },
    {
      title: 'Job', dataIndex: 'job', width: 100, align: 'center',
      render: job => job ? (
        <Tooltip title={
          <div style={{ fontSize: 12 }}>
            <div>Sources: {[...(job.subreddits || []).filter(Boolean).map(s => `r/${s}`), ...(job.search_queries || []).filter(Boolean)].join(', ') || '—'}</div>
            <div>Sort: {job.sort || '—'}</div>
            <div>Scraped: {job.scraped_at?.split('T')[0] || '—'}</div>
          </div>
        }>
          <Tag style={{ cursor: 'help' }}><InfoCircleOutlined /> {job.job_id?.slice(0, 6)}</Tag>
        </Tooltip>
      ) : <span style={{ color: '#ccc' }}>—</span>,
    },
  ]

  return (
    <Spin spinning={loading}>
      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>Posts ({data.total})</span>
        <Space>
          <Select
            placeholder="Sentiment" allowClear style={{ width: 130 }}
            value={sentimentFilter} onChange={setSentimentFilter}
            options={[
              { value: 'positive', label: 'Positive' },
              { value: 'negative', label: 'Negative' },
              { value: 'neutral', label: 'Neutral' },
              { value: 'mixed', label: 'Mixed' },
            ]}
          />
          <Button icon={<DownloadOutlined />} loading={exporting} onClick={exportAll}>
            Export All
          </Button>
        </Space>
      </div>

      <Card bodyStyle={{ padding: 0 }}>
        <Table
          dataSource={data.posts} columns={columns} rowKey="id" size="small"
          pagination={{
            current: page, pageSize, total: data.total, showSizeChanger: false,
            onChange: p => setPage(p),
          }}
        />
      </Card>

      <Modal
        open={!!detail} onCancel={() => setDetail(null)} footer={null}
        width={750} title={detail?.title || 'Post Detail'}
      >
        {detail && (
          <Descriptions bordered column={2} size="small">
            <Descriptions.Item label="Source">{detail.source_type}</Descriptions.Item>
            <Descriptions.Item label="Subreddit">{detail.subreddit || '—'}</Descriptions.Item>
            <Descriptions.Item label="Author">{detail.author || '—'}</Descriptions.Item>
            <Descriptions.Item label="Date">{detail.source_created_date || '—'}</Descriptions.Item>
            <Descriptions.Item label="Score">{detail.score ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="Comments">{detail.num_comments ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="Sentiment" span={2}>
              {detail.sentiment ? (
                <Space>
                  <Badge status={detail.sentiment.label === 'positive' ? 'success' : detail.sentiment.label === 'negative' ? 'error' : 'default'} />
                  <Tag color={SENTIMENT_COLORS[detail.sentiment.label]}>{detail.sentiment.label}</Tag>
                  <span>Score: {detail.sentiment.score}</span>
                  <span>Impact: {detail.sentiment.impact_score}</span>
                </Space>
              ) : '—'}
            </Descriptions.Item>
            {detail.sentiment?.summary && (
              <Descriptions.Item label="AI Summary" span={2}>
                <div style={{ fontSize: 13 }}>{detail.sentiment.summary}</div>
              </Descriptions.Item>
            )}
            {detail.sentiment?.intent && (
              <Descriptions.Item label="Intent">
                <Tag color="blue">{detail.sentiment.intent}</Tag>
              </Descriptions.Item>
            )}
            {detail.sentiment?.audience_type && (
              <Descriptions.Item label="Audience">{detail.sentiment.audience_type}</Descriptions.Item>
            )}
            {(detail.sentiment?.toxicity_score != null || detail.sentiment?.actionability_score != null) && (
              <Descriptions.Item label="Scores" span={2}>
                <Space size={24}>
                  {detail.sentiment.toxicity_score != null && (
                    <span>Toxicity: <Progress type="circle" size={32} percent={Math.round(detail.sentiment.toxicity_score * 100)}
                      strokeColor={detail.sentiment.toxicity_score > 0.5 ? '#ff4d4f' : '#52c41a'} /></span>
                  )}
                  {detail.sentiment.actionability_score != null && (
                    <span>Actionability: <Progress type="circle" size={32} percent={Math.round(detail.sentiment.actionability_score * 100)}
                      strokeColor="#1890ff" /></span>
                  )}
                </Space>
              </Descriptions.Item>
            )}
            {detail.sentiment?.narrative_tags?.length > 0 && (
              <Descriptions.Item label="Narratives" span={2}>
                <Space size={4} wrap>
                  {detail.sentiment.narrative_tags.map(t => <Tag key={t} color="purple">{t}</Tag>)}
                </Space>
              </Descriptions.Item>
            )}
            {detail.sentiment?.entities?.length > 0 && (
              <Descriptions.Item label="Entities" span={2}>
                <Space size={4} wrap>
                  {detail.sentiment.entities.map((e, i) => (
                    <Tag key={i} color={e.sentiment === 'positive' ? 'green' : e.sentiment === 'negative' ? 'red' : 'default'}>
                      {e.name} ({e.type})
                    </Tag>
                  ))}
                </Space>
              </Descriptions.Item>
            )}
            {detail.sentiment?.key_claims?.length > 0 && (
              <Descriptions.Item label="Key Claims" span={2}>
                <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                  {detail.sentiment.key_claims.map((c, i) => (
                    <li key={i}>{c.claim} {c.verifiable && <Tag color="blue" style={{ fontSize: 10 }}>verifiable</Tag>}</li>
                  ))}
                </ul>
              </Descriptions.Item>
            )}
            {detail.sentiment?.emotions?.length > 0 && (
              <Descriptions.Item label="Emotions" span={2}>
                <Space size={4} wrap>
                  {detail.sentiment.emotions.map((e, i) => (
                    <Tag key={i}>{e.emotion} ({(e.intensity * 100).toFixed(0)}%)</Tag>
                  ))}
                </Space>
              </Descriptions.Item>
            )}
            <Descriptions.Item label="Content" span={2}>
              <div style={{ maxHeight: 250, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 13 }}>
                {detail.snippet}
              </div>
            </Descriptions.Item>
            {detail.source_url && (
              <Descriptions.Item label="Link" span={2}>
                <a href={detail.source_url} target="_blank" rel="noopener noreferrer">{detail.source_url}</a>
              </Descriptions.Item>
            )}
            {detail.job && (
              <>
                <Descriptions.Item label="Job ID">{detail.job.job_id?.slice(0, 8)}</Descriptions.Item>
                <Descriptions.Item label="Scraped">{detail.job.scraped_at?.split('T')[0] || '—'}</Descriptions.Item>
                <Descriptions.Item label="Sources" span={2}>
                  <Space size={4} wrap>
                    {(detail.job.subreddits || []).filter(Boolean).map(s => <Tag key={s}>r/{s}</Tag>)}
                    {(detail.job.search_queries || []).filter(Boolean).map(q => <Tag key={q} color="blue">{q}</Tag>)}
                    {detail.job.sort && <Tag color="default">sort: {detail.job.sort}</Tag>}
                  </Space>
                </Descriptions.Item>
              </>
            )}
          </Descriptions>
        )}
      </Modal>
    </Spin>
  )
}
