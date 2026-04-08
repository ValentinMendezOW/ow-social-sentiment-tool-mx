import { useEffect, useState, useCallback, useMemo } from 'react'
import { Row, Col, Card, Spin, Table, Tag, Button, Select, Radio, Empty, Space, Statistic } from 'antd'
import { DownloadOutlined, ArrowRightOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'
import dayjs from 'dayjs'

export default function CoMention() {
  const { filters, selectedTopics, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [words, setWords] = useState([])
  const [phrases, setPhrases] = useState([])

  // Local slicers
  const [subreddits, setSubreddits] = useState([])
  const [localSubreddit, setLocalSubreddit] = useState(null)
  const [timeRange, setTimeRange] = useState('all')

  // Selection state
  const [selectedTerm, setSelectedTerm] = useState(null)  // { term, type: 'word'|'phrase' }
  const [coData, setCoData] = useState(null)
  const [coLoading, setCoLoading] = useState(false)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title); setDrawerFilters(fp); setDrawerOpen(true)
  }, [])

  // Compute date_from from time range preset
  const localFilters = useMemo(() => {
    const p = { ...filtersToParams(filters), project_id: projectId }
    if (runId) p.run_id = runId
    if (localSubreddit) p.subreddit = localSubreddit
    if (timeRange !== 'all') {
      const days = { '7d': 7, '30d': 30, '90d': 90 }[timeRange] || 0
      if (days) p.date_from = dayjs().subtract(days, 'day').format('YYYY-MM-DD')
    }
    return p
  }, [filters, projectId, runId, localSubreddit, timeRange])

  // Fetch subreddits for the slicer
  useEffect(() => {
    if (!projectId) return
    api.get('/overview/subreddits', { params: { project_id: projectId } })
      .then(r => setSubreddits(Array.isArray(r.data) ? r.data : []))
      .catch(() => setSubreddits([]))
  }, [projectId])

  // Fetch top words + phrases
  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    setSelectedTerm(null)
    setCoData(null)

    Promise.all([
      api.get('/overview/top-words', { params: { ...localFilters, limit: 40 } }).catch(() => ({ data: [] })),
      api.get('/overview/top-phrases', { params: { ...localFilters, limit: 30 } }).catch(() => ({ data: [] })),
    ]).then(([wR, pR]) => {
      setWords(Array.isArray(wR.data) ? wR.data : [])
      setPhrases(Array.isArray(pR.data) ? pR.data : [])
      setLoading(false)
    })
  }, [localFilters])

  // Fetch co-mentions when a term is selected
  useEffect(() => {
    if (!selectedTerm || !projectId) { setCoData(null); return }
    setCoLoading(true)
    api.get('/overview/co-mentions', {
      params: { ...localFilters, term: selectedTerm.term, term_type: selectedTerm.type, limit: 25 }
    }).then(r => setCoData(r.data))
      .catch(() => setCoData(null))
      .finally(() => setCoLoading(false))
  }, [selectedTerm, localFilters])

  const handleSelectTerm = (term, type) => {
    if (selectedTerm?.term === term && selectedTerm?.type === type) {
      setSelectedTerm(null)  // deselect
    } else {
      setSelectedTerm({ term, type })
    }
  }

  const barOpt = (data, nameKey, countKey, color, onClick) => ({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 130, right: 50, top: 10, bottom: 20 },
    xAxis: { type: 'value' },
    yAxis: {
      type: 'category',
      data: data.slice(0, 20).map(d => d[nameKey]).reverse(),
      axisLabel: { width: 115, overflow: 'truncate', fontSize: 11 },
    },
    series: [{
      type: 'bar', data: data.slice(0, 20).map(d => d[countKey]).reverse(), color,
      label: { show: true, position: 'right', formatter: '{c}', fontSize: 11 },
      emphasis: { itemStyle: { shadowBlur: 4, shadowColor: 'rgba(0,0,0,0.3)' } },
    }],
  })

  const isSelected = (term, type) => selectedTerm?.term === term && selectedTerm?.type === type

  const wordColumns = [
    {
      title: 'Word', dataIndex: 'word', key: 'word',
      render: (t) => <Tag color={isSelected(t, 'word') ? 'orange' : 'gold'} style={{ cursor: 'pointer', fontWeight: isSelected(t, 'word') ? 700 : 400 }}>{t}</Tag>,
    },
    { title: 'Posts', dataIndex: 'count', key: 'count', width: 70, sorter: (a, b) => a.count - b.count },
    { title: 'TF-IDF', dataIndex: 'score', key: 'score', width: 80, render: v => v?.toFixed(2) },
  ]

  const phraseColumns = [
    {
      title: 'Phrase', dataIndex: 'phrase', key: 'phrase',
      render: (t) => <Tag color={isSelected(t, 'phrase') ? 'geekblue' : 'blue'} style={{ cursor: 'pointer', fontWeight: isSelected(t, 'phrase') ? 700 : 400 }}>{t}</Tag>,
    },
    { title: 'Posts', dataIndex: 'count', key: 'count', width: 70, sorter: (a, b) => a.count - b.count },
    { title: 'TF-IDF', dataIndex: 'score', key: 'score', width: 80, render: v => v?.toFixed(2) },
  ]

  return (
    <Spin spinning={loading}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>Co-Mention Analysis</span>
        <Space>
          <Select
            placeholder="All subreddits"
            allowClear
            style={{ width: 180 }}
            value={localSubreddit || undefined}
            onChange={v => setLocalSubreddit(v || null)}
            options={subreddits.map(s => ({ value: s.subreddit, label: `r/${s.subreddit} (${s.count})` }))}
          />
          <Radio.Group value={timeRange} onChange={e => setTimeRange(e.target.value)} size="small">
            <Radio.Button value="7d">7 days</Radio.Button>
            <Radio.Button value="30d">30 days</Radio.Button>
            <Radio.Button value="90d">90 days</Radio.Button>
            <Radio.Button value="all">All time</Radio.Button>
          </Radio.Group>
        </Space>
      </div>

      <Row gutter={[16, 16]}>
        {/* Left: Top words & phrases (select from here) */}
        <Col span={selectedTerm ? 12 : 24}>
          <Row gutter={[16, 16]}>
            <Col span={selectedTerm ? 24 : 12}>
              <Card title="Top Words" size="small"
                extra={
                  <Space>
                    <Tag color="gold">{words.length} words</Tag>
                    <Button icon={<DownloadOutlined />} size="small" type="text"
                      onClick={() => downloadCSV('top_words.csv', ['Word', 'Count', 'TF-IDF'], words.map(w => [w.word, w.count, w.score]))} />
                  </Space>
                }>
                {words.length > 0 ? (
                  <>
                    <ReactECharts
                      option={barOpt(words, 'word', 'count', '#d4a843')}
                      style={{ height: 400 }}
                      onEvents={{
                        click: p => handleSelectTerm(p.name, 'word'),
                      }}
                    />
                    <Table dataSource={words} columns={wordColumns} rowKey="word"
                      size="small" pagination={{ pageSize: 8, size: 'small' }}
                      rowClassName={r => isSelected(r.word, 'word') ? 'ant-table-row-selected' : ''}
                      onRow={r => ({
                        onClick: () => handleSelectTerm(r.word, 'word'),
                        style: { cursor: 'pointer' },
                      })} />
                  </>
                ) : <Empty description="No word data — run 'keywords' analysis step first" />}
              </Card>
            </Col>
            <Col span={selectedTerm ? 24 : 12}>
              <Card title="Top Phrases" size="small"
                extra={
                  <Space>
                    <Tag color="blue">{phrases.length} phrases</Tag>
                    <Button icon={<DownloadOutlined />} size="small" type="text"
                      onClick={() => downloadCSV('top_phrases.csv', ['Phrase', 'Count', 'TF-IDF'], phrases.map(p => [p.phrase, p.count, p.score]))} />
                  </Space>
                }>
                {phrases.length > 0 ? (
                  <>
                    <ReactECharts
                      option={barOpt(phrases, 'phrase', 'count', '#5b8c5a')}
                      style={{ height: 400 }}
                      onEvents={{
                        click: p => handleSelectTerm(p.name, 'phrase'),
                      }}
                    />
                    <Table dataSource={phrases} columns={phraseColumns} rowKey="phrase"
                      size="small" pagination={{ pageSize: 8, size: 'small' }}
                      rowClassName={r => isSelected(r.phrase, 'phrase') ? 'ant-table-row-selected' : ''}
                      onRow={r => ({
                        onClick: () => handleSelectTerm(r.phrase, 'phrase'),
                        style: { cursor: 'pointer' },
                      })} />
                  </>
                ) : <Empty description="No phrase data — run 'keywords' analysis step first" />}
              </Card>
            </Col>
          </Row>
        </Col>

        {/* Right: Co-mentions panel (appears on selection) */}
        {selectedTerm && (
          <Col span={12}>
            <Card
              title={
                <span>
                  Co-mentions with{' '}
                  <Tag color={selectedTerm.type === 'word' ? 'orange' : 'geekblue'} style={{ fontSize: 14 }}>
                    {selectedTerm.term}
                  </Tag>
                </span>
              }
              size="small"
              extra={
                <Button size="small" onClick={() => setSelectedTerm(null)}>Clear</Button>
              }
            >
              <Spin spinning={coLoading}>
                {coData ? (
                  <>
                    <Statistic
                      title="Posts containing this term"
                      value={coData.total_posts}
                      style={{ marginBottom: 16 }}
                    />

                    {coData.co_words?.length > 0 && (
                      <Card type="inner" title="Co-occurring Words" size="small" style={{ marginBottom: 12 }}>
                        <ReactECharts
                          option={barOpt(coData.co_words, 'word', 'co_count', '#d4a843')}
                          style={{ height: Math.max(200, Math.min(coData.co_words.length * 24, 500)) }}
                          onEvents={{
                            click: p => openDrawer(
                              `"${selectedTerm.term}" + "${p.name}"`,
                              { keyword: `${selectedTerm.term} ${p.name}` }
                            ),
                          }}
                        />
                        <Table
                          dataSource={coData.co_words}
                          rowKey="word"
                          size="small"
                          pagination={{ pageSize: 8, size: 'small' }}
                          onRow={r => ({
                            onClick: () => openDrawer(
                              `"${selectedTerm.term}" + "${r.word}"`,
                              { keyword: `${selectedTerm.term} ${r.word}` }
                            ),
                            style: { cursor: 'pointer' },
                          })}
                          columns={[
                            { title: 'Word', dataIndex: 'word', render: t => <Tag color="gold">{t}</Tag> },
                            { title: 'Co-occurs in', dataIndex: 'co_count', width: 90, render: v => `${v} posts`, sorter: (a, b) => a.co_count - b.co_count },
                            { title: 'TF-IDF', dataIndex: 'score', width: 70, render: v => v?.toFixed(2) },
                          ]}
                        />
                      </Card>
                    )}

                    {coData.co_phrases?.length > 0 && (
                      <Card type="inner" title="Co-occurring Phrases" size="small">
                        <ReactECharts
                          option={barOpt(coData.co_phrases, 'phrase', 'co_count', '#5b8c5a')}
                          style={{ height: Math.max(200, Math.min(coData.co_phrases.length * 24, 400)) }}
                          onEvents={{
                            click: p => openDrawer(
                              `"${selectedTerm.term}" + "${p.name}"`,
                              { keyword: `${selectedTerm.term}` }
                            ),
                          }}
                        />
                        <Table
                          dataSource={coData.co_phrases}
                          rowKey="phrase"
                          size="small"
                          pagination={{ pageSize: 8, size: 'small' }}
                          onRow={r => ({
                            onClick: () => openDrawer(
                              `"${selectedTerm.term}" + "${r.phrase}"`,
                              { keyword: `${selectedTerm.term}` }
                            ),
                            style: { cursor: 'pointer' },
                          })}
                          columns={[
                            { title: 'Phrase', dataIndex: 'phrase', render: t => <Tag color="blue">{t}</Tag> },
                            { title: 'Co-occurs in', dataIndex: 'co_count', width: 90, render: v => `${v} posts`, sorter: (a, b) => a.co_count - b.co_count },
                            { title: 'TF-IDF', dataIndex: 'score', width: 70, render: v => v?.toFixed(2) },
                          ]}
                        />
                      </Card>
                    )}

                    {(!coData.co_words?.length && !coData.co_phrases?.length) && (
                      <Empty description="No co-mentions found" />
                    )}
                  </>
                ) : (
                  <Empty description="Select a word or phrase to see co-mentions" />
                )}
              </Spin>
            </Card>
          </Col>
        )}
      </Row>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
