import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Card, Form, Input, InputNumber, Button, List, Tag, Space, message,
  Select, Table, Badge, Divider, Checkbox, Tabs, Typography, Tooltip,
  Popconfirm, Switch, Alert, Progress, Steps, Collapse, Drawer, Dropdown, Modal
} from 'antd'
import {
  PlusOutlined, PlayCircleOutlined, ReloadOutlined, ThunderboltOutlined,
  RocketOutlined, DeleteOutlined, CheckOutlined, CloseOutlined,
  EyeOutlined, SearchOutlined, MinusCircleOutlined, EditOutlined,
  DownloadOutlined, UploadOutlined, BranchesOutlined, InfoCircleOutlined,
  PauseCircleOutlined, MoreOutlined, ExportOutlined, ClearOutlined
} from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'

const { Text, Paragraph } = Typography
const { Panel } = Collapse

const STATUS_COLORS = {
  pending: 'default', discovering: 'processing', discovered: 'cyan',
  previewing: 'processing', previewed: 'blue', fetching: 'processing', fetched: 'blue',
  filtering: 'processing', filtered: 'geekblue',
  approved: 'purple', scraping: 'processing',
  running: 'processing', done: 'success', failed: 'error',
}
const STATUS_LABELS = {
  previewing: 'fetching', previewed: 'fetched',
}

const PHASE_STEPS = ['discover', 'fetch', 'filter', 'review', 'scrape', 'done']
const PHASE_TO_BACKEND = { discover: 'discover', fetch: 'preview', filter: 'filter', review: 'review', scrape: 'scrape', done: 'done' }
const BACKEND_PHASE_TO_UI = { discover: 'discover', preview: 'fetch', filter: 'filter', review: 'review', scrape: 'scrape', done: 'done' }

function phaseIndex(phase) {
  const uiPhase = BACKEND_PHASE_TO_UI[phase] || phase
  const idx = PHASE_STEPS.indexOf(uiPhase)
  return idx >= 0 ? idx : 0
}

// =====================================================
// Projects Tab
// =====================================================
function ProjectsTab({ projects, loadProjects, selectedProject, setSelectedProject }) {
  const [form] = Form.useForm()
  const [editForm] = Form.useForm()
  const [targetAliases, setTargetAliases] = useState([''])
  const [competitors, setCompetitors] = useState([{ name: '', aliases: [''] }])
  const [editOpen, setEditOpen] = useState(false)
  const [editProject, setEditProject] = useState(null)
  const [editTargetAliases, setEditTargetAliases] = useState([''])
  const [editCompetitors, setEditCompetitors] = useState([{ name: '', aliases: [''] }])

  const addTargetAlias = () => setTargetAliases([...targetAliases, ''])
  const removeTargetAlias = (idx) => setTargetAliases(targetAliases.filter((_, i) => i !== idx))
  const updateTargetAlias = (idx, val) => { const c = [...targetAliases]; c[idx] = val; setTargetAliases(c) }

  const addCompetitor = () => setCompetitors([...competitors, { name: '', aliases: [''] }])
  const removeCompetitor = (idx) => setCompetitors(competitors.filter((_, i) => i !== idx))
  const updateCompetitorName = (idx, val) => { const c = [...competitors]; c[idx] = { ...c[idx], name: val }; setCompetitors(c) }
  const addCompetitorAlias = (cIdx) => {
    const c = [...competitors]; c[cIdx] = { ...c[cIdx], aliases: [...c[cIdx].aliases, ''] }; setCompetitors(c)
  }
  const removeCompetitorAlias = (cIdx, aIdx) => {
    const c = [...competitors]; c[cIdx] = { ...c[cIdx], aliases: c[cIdx].aliases.filter((_, i) => i !== aIdx) }; setCompetitors(c)
  }
  const updateCompetitorAlias = (cIdx, aIdx, val) => {
    const c = [...competitors]; const a = [...c[cIdx].aliases]; a[aIdx] = val; c[cIdx] = { ...c[cIdx], aliases: a }; setCompetitors(c)
  }

  const handleCreate = async (values) => {
    try {
      const compNames = competitors.map(c => c.name.trim()).filter(Boolean)
      const compAliases = {}
      competitors.forEach(c => {
        const name = c.name.trim()
        const aliases = c.aliases.map(a => a.trim()).filter(Boolean)
        if (name && aliases.length > 0) compAliases[name] = aliases
      })
      const tAliases = targetAliases.map(a => a.trim()).filter(Boolean)
      const aspects = values.aspect_categories ? values.aspect_categories.split(',').map(s => s.trim()).filter(Boolean) : []
      await api.post('/projects/', {
        name: values.name,
        description: values.description || '',
        target_company: values.target_company || '',
        target_aliases: tAliases,
        competitors: compNames,
        competitor_aliases: compAliases,
        aspect_categories: aspects,
      })
      message.success('Project created')
      form.resetFields()
      setTargetAliases([''])
      setCompetitors([{ name: '', aliases: [''] }])
      loadProjects()
    } catch {
      message.error('Failed to create project')
    }
  }

  const openEdit = (project) => {
    setEditProject(project)
    editForm.setFieldsValue({
      name: project.name,
      target_company: project.target_company || '',
      aspect_categories: project.aspect_categories?.join(', ') || '',
      description: project.description || '',
      analysis_guidance: project.analysis_guidance || '',
    })
    setEditTargetAliases(project.target_aliases?.length ? [...project.target_aliases] : [''])
    const comps = project.competitors?.map(name => ({
      name,
      aliases: project.competitor_aliases?.[name]?.length ? [...project.competitor_aliases[name]] : [''],
    })) || [{ name: '', aliases: [''] }]
    setEditCompetitors(comps.length > 0 ? comps : [{ name: '', aliases: [''] }])
    setEditOpen(true)
  }

  const handleEditSave = async (values) => {
    if (!editProject) return
    try {
      const compNames = editCompetitors.map(c => c.name.trim()).filter(Boolean)
      const compAliases = {}
      editCompetitors.forEach(c => {
        const name = c.name.trim()
        const aliases = c.aliases.map(a => a.trim()).filter(Boolean)
        if (name && aliases.length > 0) compAliases[name] = aliases
      })
      const tAliases = editTargetAliases.map(a => a.trim()).filter(Boolean)
      const aspects = values.aspect_categories ? values.aspect_categories.split(',').map(s => s.trim()).filter(Boolean) : []
      await api.put(`/projects/${editProject.id}`, {
        name: values.name,
        description: values.description || '',
        target_company: values.target_company || '',
        target_aliases: tAliases,
        competitors: compNames,
        competitor_aliases: compAliases,
        aspect_categories: aspects,
        analysis_guidance: values.analysis_guidance || '',
      })
      message.success('Project updated')
      setEditOpen(false)
      loadProjects()
    } catch {
      message.error('Failed to update project')
    }
  }

  const handleDelete = async (projectId) => {
    try {
      await api.delete(`/projects/${projectId}`)
      message.success('Project deleted')
      if (selectedProject === projectId) setSelectedProject(null)
      loadProjects()
    } catch {
      message.error('Failed to delete project')
    }
  }

  return (
    <div>
      <Card title="Create New Project" size="small" style={{ marginBottom: 16 }}>
        <Form form={form} layout="vertical" onFinish={handleCreate}>
          <Form.Item name="name" label="Name" rules={[{ required: true }]}>
            <Input placeholder="e.g. Acme Analysis" />
          </Form.Item>

          {/* Target Company + Aliases inline */}
          <div style={{ marginBottom: 16 }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Target Company</Text>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <Form.Item name="target_company" noStyle>
                <Input placeholder="e.g. Acme Corp" style={{ width: 200 }} />
              </Form.Item>
              <div style={{ flex: 1, minWidth: 200 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>Aliases:</Text>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                  {targetAliases.map((alias, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <Input
                        size="small" placeholder="alias"
                        value={alias} onChange={e => updateTargetAlias(idx, e.target.value)}
                        style={{ width: 140 }}
                      />
                      {targetAliases.length > 1 && (
                        <Button icon={<MinusCircleOutlined />} size="small" type="text" danger onClick={() => removeTargetAlias(idx)} />
                      )}
                    </div>
                  ))}
                  <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={addTargetAlias}>Alias</Button>
                </div>
              </div>
            </div>
          </div>

          {/* Competitors — each row: name + aliases inline */}
          <div style={{ marginBottom: 16 }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>
              Competitors
            </Text>
            {competitors.map((comp, cIdx) => (
              <div key={cIdx}
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap',
                         marginBottom: 8, padding: '6px 10px', background: '#fafafa', borderRadius: 6 }}
              >
                <Input
                  placeholder="Competitor name"
                  value={comp.name} onChange={e => updateCompetitorName(cIdx, e.target.value)}
                  style={{ width: 200 }}
                />
                <div style={{ flex: 1, minWidth: 200 }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>Aliases:</Text>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                    {comp.aliases.map((alias, aIdx) => (
                      <div key={aIdx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <Input
                          size="small" placeholder="alias"
                          value={alias} onChange={e => updateCompetitorAlias(cIdx, aIdx, e.target.value)}
                          style={{ width: 140 }}
                        />
                        {comp.aliases.length > 1 && (
                          <Button icon={<MinusCircleOutlined />} size="small" type="text" danger onClick={() => removeCompetitorAlias(cIdx, aIdx)} />
                        )}
                      </div>
                    ))}
                    <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => addCompetitorAlias(cIdx)}>Alias</Button>
                  </div>
                </div>
                {competitors.length > 1 && (
                  <Button icon={<DeleteOutlined />} size="small" type="text" danger
                    style={{ marginTop: 4 }} onClick={() => removeCompetitor(cIdx)} />
                )}
              </div>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={addCompetitor}>
              Add Competitor
            </Button>
          </div>

          <Form.Item name="aspect_categories" label="Aspects of Interest (metadata, comma-separated)">
            <Input placeholder="e.g. customer_service, pricing, product_quality — for reference only, filters set per job" />
          </Form.Item>
          <Form.Item name="description" label="Description">
            <Input.TextArea rows={2} placeholder="Optional project description" />
          </Form.Item>
          <Button type="primary" htmlType="submit" icon={<PlusOutlined />}>Create Project</Button>
        </Form>
      </Card>

      <Card title="Existing Projects" size="small">
        <List
          dataSource={projects} size="small"
          renderItem={project => (
            <List.Item
              actions={[
                <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(project)}>Edit</Button>,
                <Button size="small" type={project.id === selectedProject ? 'primary' : 'default'}
                  onClick={() => setSelectedProject(project.id)}>
                  {project.id === selectedProject ? 'Active' : 'Select'}
                </Button>,
                <Popconfirm title="Delete this project and all its data?" onConfirm={() => handleDelete(project.id)}
                  okText="Delete" okButtonProps={{ danger: true }}>
                  <Button size="small" danger icon={<DeleteOutlined />} />
                </Popconfirm>,
              ]}
            >
              <List.Item.Meta
                title={<span>{project.name} {project.id === selectedProject && <Tag color="gold">Active</Tag>}</span>}
                description={
                  <Space size={4} wrap direction="vertical" style={{ width: '100%' }}>
                    <Space size={4} wrap>
                      {project.target_company && (
                        <Tooltip title={project.target_aliases?.length ? `Aliases: ${project.target_aliases.join(', ')}` : ''}>
                          <Tag color="green">{project.target_company}{project.target_aliases?.length > 0 && ` (+${project.target_aliases.length})`}</Tag>
                        </Tooltip>
                      )}
                      {project.competitors?.map(c => {
                        const aliases = project.competitor_aliases?.[c] || []
                        return (
                          <Tooltip key={c} title={aliases.length ? `Aliases: ${aliases.join(', ')}` : ''}>
                            <Tag color="blue">{c}{aliases.length > 0 && ` (+${aliases.length})`}</Tag>
                          </Tooltip>
                        )
                      })}
                      {project.aspect_categories?.map(a => <Tag key={a} color="orange">{a}</Tag>)}
                    </Space>
                  </Space>
                }
              />
            </List.Item>
          )}
          locale={{ emptyText: 'No projects yet.' }}
        />
      </Card>

      {/* Edit Project Drawer */}
      <Drawer
        title={`Edit Project: ${editProject?.name || ''}`}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        width={600}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button type="primary" onClick={() => editForm.submit()}>Save Changes</Button>
          </div>
        }
      >
        <Form form={editForm} layout="vertical" onFinish={handleEditSave}>
          <Form.Item name="name" label="Name" rules={[{ required: true }]}>
            <Input />
          </Form.Item>

          <div style={{ marginBottom: 16 }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Target Company</Text>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <Form.Item name="target_company" noStyle>
                <Input placeholder="Company name" style={{ width: 200 }} />
              </Form.Item>
              <div style={{ flex: 1, minWidth: 200 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>Aliases:</Text>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                  {editTargetAliases.map((alias, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <Input
                        size="small" placeholder="alias" value={alias}
                        onChange={e => { const c = [...editTargetAliases]; c[idx] = e.target.value; setEditTargetAliases(c) }}
                        style={{ width: 140 }}
                      />
                      {editTargetAliases.length > 1 && (
                        <Button icon={<MinusCircleOutlined />} size="small" type="text" danger
                          onClick={() => setEditTargetAliases(editTargetAliases.filter((_, i) => i !== idx))} />
                      )}
                    </div>
                  ))}
                  <Button type="dashed" size="small" icon={<PlusOutlined />}
                    onClick={() => setEditTargetAliases([...editTargetAliases, ''])}>Alias</Button>
                </div>
              </div>
            </div>
          </div>

          <div style={{ marginBottom: 16 }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Competitors</Text>
            {editCompetitors.map((comp, cIdx) => (
              <div key={cIdx}
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap',
                         marginBottom: 8, padding: '6px 10px', background: '#fafafa', borderRadius: 6 }}
              >
                <Input
                  placeholder="Competitor name" value={comp.name}
                  onChange={e => { const c = [...editCompetitors]; c[cIdx] = { ...c[cIdx], name: e.target.value }; setEditCompetitors(c) }}
                  style={{ width: 200 }}
                />
                <div style={{ flex: 1, minWidth: 200 }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>Aliases:</Text>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                    {comp.aliases.map((alias, aIdx) => (
                      <div key={aIdx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <Input
                          size="small" placeholder="alias" value={alias}
                          onChange={e => {
                            const c = [...editCompetitors]; const a = [...c[cIdx].aliases]; a[aIdx] = e.target.value
                            c[cIdx] = { ...c[cIdx], aliases: a }; setEditCompetitors(c)
                          }}
                          style={{ width: 140 }}
                        />
                        {comp.aliases.length > 1 && (
                          <Button icon={<MinusCircleOutlined />} size="small" type="text" danger
                            onClick={() => {
                              const c = [...editCompetitors]; c[cIdx] = { ...c[cIdx], aliases: c[cIdx].aliases.filter((_, i) => i !== aIdx) }
                              setEditCompetitors(c)
                            }} />
                        )}
                      </div>
                    ))}
                    <Button type="dashed" size="small" icon={<PlusOutlined />}
                      onClick={() => { const c = [...editCompetitors]; c[cIdx] = { ...c[cIdx], aliases: [...c[cIdx].aliases, ''] }; setEditCompetitors(c) }}>
                      Alias
                    </Button>
                  </div>
                </div>
                {editCompetitors.length > 1 && (
                  <Button icon={<DeleteOutlined />} size="small" type="text" danger style={{ marginTop: 4 }}
                    onClick={() => setEditCompetitors(editCompetitors.filter((_, i) => i !== cIdx))} />
                )}
              </div>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />}
              onClick={() => setEditCompetitors([...editCompetitors, { name: '', aliases: [''] }])}>
              Add Competitor
            </Button>
          </div>

          <Form.Item name="aspect_categories" label="Aspects of Interest (metadata, comma-separated)">
            <Input placeholder="For reference only — filters set per job" />
          </Form.Item>
          <Form.Item name="analysis_guidance" label="Analysis Guidance" tooltip="Custom instructions for LLM analysis of this project's posts">
            <Input.TextArea rows={3} placeholder="e.g. Focus on customer service complaints. Flag mentions of pricing changes." />
          </Form.Item>
          <Form.Item name="description" label="Description">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Drawer>
    </div>
  )
}

// =====================================================
// Data Sources Tab (multi-subreddit / multi-query)
// =====================================================
function DataSourcesTab({ selectedProject, loadJobs }) {
  const [subreddits, setSubreddits] = useState([''])
  const [searchQueries, setSearchQueries] = useState([''])
  const [sort, setSort] = useState('new')
  const [maxPages, setMaxPages] = useState(3)
  const [timeFilter, setTimeFilter] = useState('all')
  const [searchSort, setSearchSort] = useState('relevance')
  const [searchTimeFilter, setSearchTimeFilter] = useState('year')
  const [maxComments, setMaxComments] = useState(10)
  const [relevanceThreshold, setRelevanceThreshold] = useState(0.5)
  const [minScore, setMinScore] = useState(0)
  const [minComments, setMinComments] = useState(0)
  const [maxWorkers, setMaxWorkers] = useState(4)
  const [rateLimit, setRateLimit] = useState(1.5)
  const [cartesianMode, setCartesianMode] = useState(false)
  const [maxPostsPerSearch, setMaxPostsPerSearch] = useState(0)
  const [filterTopics, setFilterTopics] = useState([''])
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [filterPrompt, setFilterPrompt] = useState('')
  const [bulkSubreddits, setBulkSubreddits] = useState(false)
  const [bulkQueries, setBulkQueries] = useState(true)
  const [loading, setLoading] = useState(false)
  const fileInputRef = useRef(null)

  const applyConfig = (cfg) => {
    setSubreddits(cfg?.subreddits?.length ? cfg.subreddits : [''])
    setSearchQueries(cfg?.search_queries?.length ? cfg.search_queries : [''])
    setSort(cfg?.sort || 'new')
    setMaxPages(cfg?.max_pages || 3)
    setTimeFilter(cfg?.time_filter || 'all')
    setSearchSort(cfg?.search_sort || 'relevance')
    setSearchTimeFilter(cfg?.search_time_filter || 'year')
    setMaxComments(cfg?.max_comments ?? 10)
    setRelevanceThreshold(cfg?.relevance_threshold ?? 0.5)
    setMinScore(cfg?.min_score ?? 0)
    setMinComments(cfg?.min_comments ?? 0)
    setMaxWorkers(cfg?.max_workers ?? 4)
    setRateLimit(cfg?.rate_limit ?? 1.5)
    setCartesianMode(cfg?.cartesian_mode ?? false)
    setMaxPostsPerSearch(cfg?.max_posts_per_search ?? 0)
    setFilterTopics(cfg?.filter_topics?.length ? cfg.filter_topics : [''])
    setDateFrom(cfg?.date_from || '')
    setDateTo(cfg?.date_to || '')
    setFilterPrompt(cfg?.filter_prompt || '')
  }

  const addSubreddit = () => setSubreddits([...subreddits, ''])
  const removeSubreddit = (idx) => setSubreddits(subreddits.filter((_, i) => i !== idx))
  const updateSubreddit = (idx, val) => { const copy = [...subreddits]; copy[idx] = val; setSubreddits(copy) }

  const addSearchQuery = () => setSearchQueries([...searchQueries, ''])
  const removeSearchQuery = (idx) => setSearchQueries(searchQueries.filter((_, i) => i !== idx))
  const updateSearchQuery = (idx, val) => { const copy = [...searchQueries]; copy[idx] = val; setSearchQueries(copy) }

  const addFilterTopic = () => setFilterTopics([...filterTopics, ''])
  const removeFilterTopic = (idx) => setFilterTopics(filterTopics.filter((_, i) => i !== idx))
  const updateFilterTopic = (idx, val) => { const copy = [...filterTopics]; copy[idx] = val; setFilterTopics(copy) }

  const buildConfig = () => ({
    subreddits: subreddits.map(s => s.trim()).filter(Boolean),
    search_queries: searchQueries.map(s => s.trim()).filter(Boolean),
    max_pages: maxPages,
    sort,
    time_filter: timeFilter,
    search_sort: searchSort,
    search_time_filter: searchTimeFilter,
    max_comments: maxComments,
    relevance_threshold: relevanceThreshold,
    min_score: minScore,
    min_comments: minComments,
    max_workers: maxWorkers,
    rate_limit: rateLimit,
    cartesian_mode: cartesianMode,
    max_posts_per_search: maxPostsPerSearch,
    filter_topics: filterTopics.map(s => s.trim()).filter(Boolean),
    date_from: dateFrom,
    date_to: dateTo,
    filter_prompt: filterPrompt,
  })

  const handleExport = () => {
    const cfg = buildConfig()
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `scrape-config-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    message.success('Config exported')
  }

  const handleImport = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (evt) => {
      try {
        const cfg = JSON.parse(evt.target.result)
        applyConfig(cfg)
        message.success('Config imported')
      } catch {
        message.error('Invalid JSON file')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleCreateJob = async () => {
    if (!selectedProject) { message.warning('Select a project first in the Projects tab'); return }
    const cfg = buildConfig()
    if (cfg.subreddits.length === 0 && cfg.search_queries.length === 0) {
      message.warning('Add at least one subreddit or search query')
      return
    }
    setLoading(true)
    try {
      await api.post('/jobs/', {
        project_id: selectedProject,
        source_type: 'reddit',
        source_subtype: cfg.subreddits.length > 0 ? 'subreddit' : 'search',
        config: cfg,
      })
      message.success('Scrape job created — discovery starting...')
      setTimeout(loadJobs, 1000)
    } catch {
      message.error('Failed to create job')
    }
    setLoading(false)
  }

  return (
    <div>
      {!selectedProject && (
        <Alert message="Select a project in the Projects tab first" type="warning" showIcon style={{ marginBottom: 16 }} />
      )}

      <Card title="Reddit Subreddits" size="small" style={{ marginBottom: 16 }}
        extra={<Switch size="small" checked={bulkSubreddits} onChange={v => {
          if (v) setBulkSubreddits(true)
          else {
            // parse textarea back to array
            setBulkSubreddits(false)
          }
        }} checkedChildren="Bulk" unCheckedChildren="List" />}
      >
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Specify one or more subreddits to discover threads from. The scraper will pull listing pages from each.
        </Paragraph>
        {bulkSubreddits ? (
          <>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
              Paste subreddit names separated by semicolons, e.g. <Text code>personalfinance; banking; investing</Text>
            </Paragraph>
            <Input.TextArea
              rows={4}
              placeholder="personalfinance; banking; investing; CreditCards"
              value={subreddits.filter(Boolean).join('; ')}
              onChange={e => {
                const val = e.target.value
                const parsed = val.split(';').map(s => s.trim())
                setSubreddits(parsed.length ? parsed : [''])
              }}
            />
          </>
        ) : (
          <>
            {subreddits.map((sub, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <Input
                  addonBefore="r/"
                  placeholder="personalfinance"
                  value={sub}
                  onChange={e => updateSubreddit(idx, e.target.value)}
                  style={{ flex: 1, maxWidth: 350 }}
                />
                <Button
                  icon={<EyeOutlined />}
                  size="small"
                  disabled={!sub.trim()}
                  onClick={() => window.open(`https://old.reddit.com/r/${encodeURIComponent(sub.trim())}`, '_blank')}
                  title="Open subreddit on Reddit"
                />
                {subreddits.length > 1 && (
                  <Button icon={<MinusCircleOutlined />} size="small" danger onClick={() => removeSubreddit(idx)} />
                )}
              </div>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={addSubreddit}>
              Add Subreddit
            </Button>
          </>
        )}
      </Card>

      <Card title="Search Queries" size="small" style={{ marginBottom: 16 }}
        extra={<Switch size="small" checked={bulkQueries} onChange={v => setBulkQueries(v)} checkedChildren="Bulk" unCheckedChildren="List" />}
      >
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          {cartesianMode
            ? 'Each search query will be searched within EACH subreddit above (cartesian product).'
            : 'Optionally add Reddit-wide search queries to find relevant discussions across all subreddits.'}
        </Paragraph>
        {bulkQueries ? (
          <>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
              Paste search queries separated by semicolons, e.g. <Text code>account opening; onboarding; customer service</Text>
            </Paragraph>
            <Input.TextArea
              rows={4}
              placeholder="account opening; onboarding; customer service; mobile banking"
              value={searchQueries.filter(Boolean).join('; ')}
              onChange={e => {
                const val = e.target.value
                const parsed = val.split(';').map(s => s.trim())
                setSearchQueries(parsed.length ? parsed : [''])
              }}
            />
          </>
        ) : (
          <>
            {searchQueries.map((q, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <Input
                  addonBefore={<SearchOutlined />}
                  placeholder="Acme Corp review"
                  value={q}
                  onChange={e => updateSearchQuery(idx, e.target.value)}
                  style={{ flex: 1, maxWidth: 400 }}
                />
                <Button
                  icon={<EyeOutlined />}
                  size="small"
                  disabled={!q.trim()}
                  onClick={() => window.open(`https://old.reddit.com/search?q=${encodeURIComponent(q.trim())}`, '_blank')}
                  title="Search on Reddit"
                />
                {searchQueries.length > 1 && (
                  <Button icon={<MinusCircleOutlined />} size="small" danger onClick={() => removeSearchQuery(idx)} />
                )}
              </div>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={addSearchQuery}>
              Add Search Query
            </Button>
          </>
        )}
        <Divider style={{ margin: '12px 0' }} />
        <Space size={16} align="center">
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Search Mode</Text>
            <Tooltip title="When ON, each search query is searched within each subreddit (cartesian join). When OFF, subreddits and search queries are independent.">
              <Switch
                checked={cartesianMode}
                onChange={v => setCartesianMode(v)}
                checkedChildren="Cartesian"
                unCheckedChildren="Independent"
              />
            </Tooltip>
          </div>
        </Space>
      </Card>

      <Card title="Filter Topics (for relevance filtering)" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Specify topics to guide the LLM relevance filter (semicolon-separated). Only posts related to these topics will pass filtering.
          These are used during scraping ONLY — not specific companies/banks (those are for analysis).
        </Paragraph>
        <Input.TextArea
          rows={3}
          placeholder="e.g. savings rate; customer service; account opening; fees; onboarding"
          value={filterTopics.filter(Boolean).join('; ')}
          onChange={e => {
            const val = e.target.value
            const parsed = val.split(';').map(s => s.trim())
            setFilterTopics(parsed.length ? parsed : [''])
          }}
        />
      </Card>

      <Card title="Filter Prompt" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Custom prompt to guide the LLM relevance filter. Leave blank to auto-generate from filter topics above.
          Can be overridden per-job in the Pipeline tab before running the filter step.
        </Paragraph>
        <Input.TextArea
          rows={3}
          value={filterPrompt}
          onChange={e => setFilterPrompt(e.target.value)}
          placeholder="e.g. Classify whether this post discusses personal banking experiences, account issues, or financial product comparisons..."
        />
      </Card>

      <Card title="Timeline" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Optionally restrict discovery to threads created within a date range.
        </Paragraph>
        <Space size={12}>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>From</Text>
            <Input
              placeholder="YYYY-MM-DD"
              value={dateFrom}
              onChange={e => setDateFrom(e.target.value)}
              style={{ width: 160 }}
            />
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>To</Text>
            <Input
              placeholder="YYYY-MM-DD"
              value={dateTo}
              onChange={e => setDateTo(e.target.value)}
              style={{ width: 160 }}
            />
          </div>
        </Space>
      </Card>

      <Card title="Scrape Settings" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
          Subreddit listing settings apply when browsing subreddits directly. Search settings apply to search queries{cartesianMode ? ' (cartesian mode)' : ''}.
        </Paragraph>
        <Space wrap size={16}>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Subreddit Sort</Text>
            <Select value={sort} onChange={v => setSort(v)} style={{ width: 120 }}
              options={[
                { value: 'new', label: 'New' }, { value: 'hot', label: 'Hot' },
                { value: 'top', label: 'Top' }, { value: 'rising', label: 'Rising' },
              ]} />
          </div>
          {sort === 'top' && (
            <div>
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Subreddit Time</Text>
              <Select value={timeFilter} onChange={v => setTimeFilter(v)} style={{ width: 120 }}
                options={[
                  { value: 'hour', label: 'Past Hour' }, { value: 'day', label: 'Past 24h' },
                  { value: 'week', label: 'Past Week' }, { value: 'month', label: 'Past Month' },
                  { value: 'year', label: 'Past Year' }, { value: 'all', label: 'All Time' },
                ]} />
            </div>
          )}
          <Divider type="vertical" style={{ height: 48 }} />
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Search Sort</Text>
            <Select value={searchSort} onChange={v => setSearchSort(v)} style={{ width: 120 }}
              options={[
                { value: 'relevance', label: 'Relevance' },
                { value: 'top', label: 'Top' },
                { value: 'new', label: 'New' },
                { value: 'comments', label: 'Comments' },
              ]} />
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Search Time</Text>
            <Select value={searchTimeFilter} onChange={v => setSearchTimeFilter(v)} style={{ width: 120 }}
              options={[
                { value: 'day', label: 'Past 24h' },
                { value: 'week', label: 'Past Week' },
                { value: 'month', label: 'Past Month' },
                { value: 'year', label: 'Past Year' },
                { value: 'all', label: 'All Time' },
              ]} />
          </div>
          <Divider type="vertical" style={{ height: 48 }} />
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Max Posts per Query</Text>
            <Tooltip title="Max posts to discover per source (subreddit listing or search query). 0 = no limit.">
              <InputNumber min={0} max={5000} value={maxPostsPerSearch} onChange={v => setMaxPostsPerSearch(v ?? 0)} style={{ width: 100 }} />
            </Tooltip>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Min Post Score</Text>
            <InputNumber min={0} max={10000} value={minScore} onChange={v => setMinScore(v ?? 0)} style={{ width: 100 }} />
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Min Comments</Text>
            <InputNumber min={0} max={5000} value={minComments} onChange={v => setMinComments(v ?? 0)} style={{ width: 100 }} />
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Preview Comments</Text>
            <Tooltip title="Max comments to fetch per thread during preview">
              <InputNumber min={1} max={100} value={maxComments} onChange={v => setMaxComments(v ?? 10)} style={{ width: 100 }} />
            </Tooltip>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Relevance Cutoff</Text>
            <Tooltip title="LLM relevance score threshold (0-1). Posts scoring below this are filtered out">
              <InputNumber min={0} max={1} step={0.05} value={relevanceThreshold} onChange={v => setRelevanceThreshold(v ?? 0.5)} style={{ width: 100 }} />
            </Tooltip>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Concurrent Workers</Text>
            <Tooltip title="Number of parallel threads for fetching / scraping. Higher = faster but more likely to get rate limited. Use 1 to be safe.">
              <InputNumber min={1} max={10} value={maxWorkers} onChange={v => setMaxWorkers(v ?? 4)} style={{ width: 100 }} />
            </Tooltip>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Rate Limit (sec)</Text>
            <Tooltip title="Minimum seconds between requests per worker. Lower = faster but riskier. Reddit rate limits aggressively below ~1s.">
              <InputNumber min={0.5} max={10} step={0.5} value={rateLimit} onChange={v => setRateLimit(v ?? 1.5)} style={{ width: 100 }} />
            </Tooltip>
          </div>
        </Space>
      </Card>

      <Space size={12}>
        <Button
          type="primary" size="large" icon={<RocketOutlined />}
          onClick={handleCreateJob} loading={loading}
          disabled={!selectedProject}
        >
          Start Discovery
        </Button>
        <Button size="large" icon={<DownloadOutlined />} onClick={handleExport}>
          Export Config
        </Button>
        <Button size="large" icon={<UploadOutlined />} onClick={() => fileInputRef.current?.click()}>
          Import Config
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json"
          style={{ display: 'none' }}
          onChange={handleImport}
        />
      </Space>
    </div>
  )
}

// =====================================================
// Pipeline Tab (jobs list + step-through + review/approve)
// =====================================================
function PipelineTab({ jobs, loadJobs, selectedProject, projects }) {
  const [reviewData, setReviewData] = useState({})  // jobId -> items[]
  const [loadingReview, setLoadingReview] = useState({})
  const [approvalChanges, setApprovalChanges] = useState({})  // jobId -> { url: bool }
  const [showLogs, setShowLogs] = useState({})  // jobId -> bool
  const [logLines, setLogLines] = useState({})  // jobId -> string[]
  const logTimers = useRef({})  // jobId -> intervalId
  const [editingTopics, setEditingTopics] = useState({})  // jobId -> string[]
  const [topicInput, setTopicInput] = useState({})  // jobId -> string
  const [editingFilterPrompt, setEditingFilterPrompt] = useState({})  // jobId -> string
  const [forkTopics, setForkTopics] = useState({})  // jobId -> string[]
  const [forkInput, setForkInput] = useState({})  // jobId -> string
  const [showFork, setShowFork] = useState({})  // jobId -> bool
  const [showExplorer, setShowExplorer] = useState({})  // jobId -> bool
  const [explorerData, setExplorerData] = useState({})  // jobId -> { items, total, page, per_page }
  const [explorerLoading, setExplorerLoading] = useState({})
  const [explorerFilter, setExplorerFilter] = useState({})  // jobId -> { status, q }
  const [explorerExpanded, setExplorerExpanded] = useState({})  // jobId -> Set(url)
  const [refreshingProgress, setRefreshingProgress] = useState({})  // jobId -> bool

  const loadReview = async (jobId) => {
    setLoadingReview(prev => ({ ...prev, [jobId]: true }))
    try {
      const res = await api.get(`/jobs/${jobId}/review`)
      setReviewData(prev => ({ ...prev, [jobId]: res.data }))
    } catch {
      message.error('Failed to load review data')
    }
    setLoadingReview(prev => ({ ...prev, [jobId]: false }))
  }

  const toggleLogs = (jobId) => {
    setShowLogs(prev => {
      const next = { ...prev, [jobId]: !prev[jobId] }
      if (next[jobId]) {
        // Start polling logs
        fetchLogs(jobId)
        logTimers.current[jobId] = setInterval(() => fetchLogs(jobId), 2000)
      } else {
        // Stop polling
        if (logTimers.current[jobId]) clearInterval(logTimers.current[jobId])
        delete logTimers.current[jobId]
      }
      return next
    })
  }

  const fetchLogs = async (jobId) => {
    try {
      const res = await api.get(`/jobs/${jobId}/logs`, { params: { tail: 200 } })
      setLogLines(prev => ({ ...prev, [jobId]: res.data.lines || [] }))
    } catch { /* ignore */ }
  }

  const fetchExplorer = async (jobId, page = 1, overrideFilter) => {
    setExplorerLoading(prev => ({ ...prev, [jobId]: true }))
    try {
      const f = overrideFilter || explorerFilter[jobId] || {}
      const res = await api.get(`/jobs/${jobId}/discovered`, {
        params: {
          page,
          per_page: 15,
          stage: f.stage || 'all',
          q: f.q || '',
          sort_by: f.sort_by || 'score',
          sort_dir: f.sort_dir || 'desc',
        }
      })
      setExplorerData(prev => ({ ...prev, [jobId]: res.data }))
    } catch {
      message.error('Failed to load discovered items')
    }
    setExplorerLoading(prev => ({ ...prev, [jobId]: false }))
  }

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      Object.values(logTimers.current).forEach(clearInterval)
    }
  }, [])

  const PHASE_GUIDANCE = {
    pending: { type: 'info', msg: 'Job created. Discovery is starting — please wait.' },
    discovering: { type: 'info', msg: 'Scanning Reddit for threads matching your sources. This takes a few minutes — you can watch progress in the logs below.' },
    discovered: { type: 'success', msg: 'Discovery complete! Click "Fetch Content" to download the full post body and top comments for each thread, or "Auto" to run all remaining steps automatically.' },
    previewing: { type: 'info', msg: 'Fetching full post body and top comments for each discovered thread. Check progress below.' },
    previewed: { type: 'success', msg: 'Fetch complete. Optionally edit the filter topics below, then click "Run Filter" to use the LLM to identify relevant threads.' },
    filtering: { type: 'info', msg: 'The LLM is scoring each thread for relevance. This may take a few minutes for large batches.' },
    filtered: { type: 'success', msg: 'Filtering done! Click "Review & Approve" to hand-pick which threads to scrape, or "Scrape (skip review)" to scrape all relevant ones.' },
    approved: { type: 'success', msg: 'Your selections are saved. Click "Scrape Approved" to download full thread content into the database.' },
    scraping: { type: 'info', msg: 'Scraping approved threads and saving to the database. Please wait...' },
    running: { type: 'info', msg: 'Running full pipeline automatically. Watch progress in the logs below.' },
    done: { type: 'success', msg: 'All done! Head to the Analysis tab to run sentiment, keyword, and topic analysis on the scraped data.' },
    failed: { type: 'error', msg: 'This step failed. Check the logs for details, then Reset to try again.' },
  }

  const handleSaveTopics = async (jobId) => {
    try {
      await api.patch(`/jobs/${jobId}/config`, { config: { filter_topics: editingTopics[jobId] || [] } })
      message.success('Filter topics updated')
      loadJobs()
    } catch { message.error('Failed to save topics') }
  }

  const handleSaveFilterPrompt = async (jobId) => {
    try {
      await api.patch(`/jobs/${jobId}/config`, { config: { filter_prompt: editingFilterPrompt[jobId] || '' } })
      message.success('Filter prompt updated')
      loadJobs()
    } catch { message.error('Failed to save filter prompt') }
  }

  const handleFork = async (jobId) => {
    try {
      await api.post(`/jobs/${jobId}/fork`, { filter_topics: forkTopics[jobId] || [] })
      message.success('Job forked — new job created with shared discovery data')
      setShowFork(prev => ({ ...prev, [jobId]: false }))
      loadJobs()
    } catch (err) {
      message.error(`Fork failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  const addTopic = (jobId, stateMap, setStateMap, inputMap, setInputMap) => {
    const val = (inputMap[jobId] || '').trim()
    if (!val) return
    const current = stateMap[jobId] || []
    if (!current.includes(val)) {
      setStateMap(prev => ({ ...prev, [jobId]: [...current, val] }))
    }
    setInputMap(prev => ({ ...prev, [jobId]: '' }))
  }

  const removeTopic = (jobId, topic, stateMap, setStateMap) => {
    setStateMap(prev => ({ ...prev, [jobId]: (prev[jobId] || []).filter(t => t !== topic) }))
  }

  const handleAction = async (jobId, action) => {
    try {
      await api.post(`/jobs/${jobId}/${action}`)
      message.success(`${action} triggered`)
      setTimeout(loadJobs, 1000)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  const handleDetachedFetch = async (jobId) => {
    const cfg = jobs.find(j => j.id === jobId)?.config || {}
    const body = {
      fetch_full: jobSettings[jobId]?.fetch_full ?? cfg.fetch_full ?? false,
      fetch_top_n: jobSettings[jobId]?.fetch_top_n ?? cfg.fetch_top_n ?? 0,
      workers: jobSettings[jobId]?.max_workers ?? cfg.max_workers ?? 4,
      rate: jobSettings[jobId]?.rate_limit ?? cfg.rate_limit ?? 4.0,
      max_comments: jobSettings[jobId]?.max_comments ?? cfg.max_comments ?? 10,
    }
    try {
      await api.post(`/jobs/${jobId}/preview-detached`, body)
      message.success('Detached fetch launched in new console window')
      setTimeout(loadJobs, 1000)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  const handleRefreshProgress = async (jobId) => {
    setRefreshingProgress(prev => ({ ...prev, [jobId]: true }))
    try {
      await api.post(`/jobs/${jobId}/refresh-progress`)
      await loadJobs()
      message.success('Progress refreshed from staging files')
    } catch (err) {
      message.error(`Refresh failed: ${err.response?.data?.detail || err.message}`)
    }
    setRefreshingProgress(prev => ({ ...prev, [jobId]: false }))
  }

  const toggleOverride = (jobId, url, value) => {
    setApprovalChanges(prev => ({
      ...prev,
      [jobId]: { ...(prev[jobId] || {}), [url]: value }
    }))
  }

  const submitApprovals = async (jobId) => {
    try {
      await api.post(`/jobs/${jobId}/approve`, { overrides: approvalChanges[jobId] || {} })
      message.success('Approvals saved — ready to scrape')
      setApprovalChanges(prev => ({ ...prev, [jobId]: {} }))
      setTimeout(loadJobs, 500)
    } catch {
      message.error('Failed to save approvals')
    }
  }

  const handleStepClick = (job, stepIndex) => {
    const currentIdx = phaseIndex(job.phase)
    if (stepIndex >= currentIdx) return // can only rewind to earlier steps
    const isActive = ['discovering', 'previewing', 'filtering', 'scraping', 'running'].includes(job.status)
    if (isActive) { message.warning('Stop the job before rewinding'); return }
    const targetStep = PHASE_STEPS[stepIndex]
    const targetPhase = PHASE_TO_BACKEND[targetStep]
    Modal.confirm({
      title: `Rewind to "${targetStep}"?`,
      content: `This will discard data from steps after "${targetStep}" and let you re-run from that point.`,
      okText: 'Rewind',
      okType: 'danger',
      onOk: async () => {
        try {
          await api.post(`/jobs/${job.id}/rewind/${targetPhase}`)
          message.success(`Rewound to ${targetStep}`)
          setTimeout(loadJobs, 500)
        } catch (err) {
          message.error(`Rewind failed: ${err.response?.data?.detail || err.message}`)
        }
      },
    })
  }

  const renderPhaseSteps = (job) => {
    const currentIdx = phaseIndex(job.phase)
    const isFailed = job.status === 'failed'
    const isActive = ['discovering', 'previewing', 'filtering', 'scraping', 'running'].includes(job.status)
    return (
      <Steps
        size="small" current={currentIdx}
        status={isFailed ? 'error' : (job.status === 'done' ? 'finish' : 'process')}
        items={PHASE_STEPS.map((step, i) => ({
          title: step.charAt(0).toUpperCase() + step.slice(1),
          style: i < currentIdx && !isActive ? { cursor: 'pointer' } : undefined,
        }))}
        onChange={(stepIndex) => handleStepClick(job, stepIndex)}
        style={{ marginBottom: 12 }}
      />
    )
  }

  const [jobSettings, setJobSettings] = useState({})  // jobId -> { max_workers, rate_limit }

  const getJobSetting = (jobId, key, fallback) => {
    if (jobSettings[jobId]?.[key] != null) return jobSettings[jobId][key]
    const cfg = jobs.find(j => j.id === jobId)?.config || {}
    return cfg[key] ?? fallback
  }

  const updateJobSetting = async (jobId, key, value) => {
    setJobSettings(prev => ({ ...prev, [jobId]: { ...prev[jobId], [key]: value } }))
    try {
      await api.patch(`/jobs/${jobId}/config`, { config: { [key]: value } })
    } catch { /* silent — will use local state */ }
  }

  const renderActions = (job) => {
    const buttons = []
    const s = job.status
    const isActive = ['discovering', 'previewing', 'filtering', 'scraping', 'running'].includes(s)

    buttons.push(
      <Tooltip key="refresh-progress-tip" title="Recount progress directly from staging files (useful for detached fetch)">
        <Button key="refresh-progress" size="small" icon={<ReloadOutlined />}
          loading={!!refreshingProgress[job.id]}
          onClick={() => handleRefreshProgress(job.id)}>
          Refresh Progress
        </Button>
      </Tooltip>
    )

    if (s === 'pending') {
      buttons.push(
        <Button key="start" size="small" type="primary" icon={<PlayCircleOutlined />}
          onClick={() => handleAction(job.id, 'resume-discover')}>
          Start Discovery
        </Button>
      )
    }
    if (s === 'discovered') {
      buttons.push(
        <span key="fetch-top" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Tooltip title="Only fetch the top N posts by score (0 = fetch all)">
            <Text type="secondary" style={{ fontSize: 12 }}>Top N:</Text>
          </Tooltip>
          <InputNumber size="small" min={0} max={99999} style={{ width: 70 }}
            value={getJobSetting(job.id, 'fetch_top_n', 0)}
            onChange={v => updateJobSetting(job.id, 'fetch_top_n', v || 0)}
          />
        </span>
      )
      buttons.push(
        <span key="fetch-full" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Tooltip title="Fetch full content + all comments (skips re-download in scrape phase)">
            <Checkbox
              checked={getJobSetting(job.id, 'fetch_full', false)}
              onChange={e => updateJobSetting(job.id, 'fetch_full', e.target.checked)}
            >
              <Text style={{ fontSize: 12 }}>Full fetch</Text>
            </Checkbox>
          </Tooltip>
        </span>
      )
      buttons.push(
        <Button key="preview" size="small" icon={<EyeOutlined />} onClick={() => handleAction(job.id, 'preview')}>
          Fetch
        </Button>
      )
      buttons.push(
        <Tooltip key="detached-tip" title="Launch fetch in a separate console window — survives tool restarts">
          <Button key="detached" size="small" icon={<ExportOutlined />} onClick={() => handleDetachedFetch(job.id)}>
            Fetch (detached)
          </Button>
        </Tooltip>
      )
      buttons.push(
        <Button key="runall" size="small" type="primary" icon={<PlayCircleOutlined />} onClick={() => handleAction(job.id, 'run-all')}>
          Auto (all steps)
        </Button>
      )
    }
    if (s === 'previewed') {
      buttons.push(
        <Button key="filter" size="small" icon={<PlayCircleOutlined />} onClick={() => handleAction(job.id, 'filter')}>
          Run Filter
        </Button>
      )
    }

    // Ingest for analysis — available once fetch is done (any phase from previewed onward)
    if (['previewed', 'filtered', 'approved', 'done'].includes(s)) {
      buttons.push(
        <Tooltip key="ingest-tip" title="Load fetched posts into DB so you can run analysis now (before full scrape)">
          <Button key="ingest" size="small" icon={<ThunderboltOutlined />}
            onClick={async () => {
              try {
                const res = await api.post(`/jobs/${job.id}/ingest-preview`)
                message.success(res.data.detail)
                setTimeout(loadJobs, 500)
              } catch (err) { message.error(err.response?.data?.detail || 'Ingest failed') }
            }}>
            Ingest for Analysis
          </Button>
        </Tooltip>
      )
    }
    if (s === 'filtered') {
      buttons.push(
        <Button key="review" size="small" icon={<EyeOutlined />}
          loading={loadingReview[job.id]}
          onClick={() => loadReview(job.id)}>
          Review & Approve
        </Button>
      )
      buttons.push(
        <Button key="scrape" size="small" icon={<PlayCircleOutlined />} onClick={() => handleAction(job.id, 'scrape')}>
          Scrape (skip review)
        </Button>
      )
    }
    if (s === 'approved') {
      buttons.push(
        <Button key="scrape" size="small" type="primary" icon={<PlayCircleOutlined />} onClick={() => handleAction(job.id, 'scrape')}>
          Scrape Approved
        </Button>
      )
    }
    if (s === 'failed') {
      buttons.push(
        <Button key="resume" size="small" type="primary" icon={<PlayCircleOutlined />}
          onClick={() => handleAction(job.id, 'resume-discover')}>
          Resume Discovery
        </Button>
      )
      buttons.push(
        <Button key="reset" size="small" icon={<ReloadOutlined />} onClick={() => handleAction(job.id, 'reset')}>
          Reset
        </Button>
      )
    }
    // Retry scrape for "done" jobs where some relevant items failed
    if (s === 'done' && job.total_relevant > 0 && (job.total_scraped || 0) < job.total_relevant) {
      buttons.push(
        <Button key="retry-scrape" size="small" icon={<ReloadOutlined />}
          onClick={() => handleAction(job.id, 'scrape')}
        >
          Retry Failed ({job.total_relevant - (job.total_scraped || 0)} remaining)
        </Button>
      )
    }
    // Stop button for any active phase
    if (isActive) {
      buttons.push(
        <Button key="cancel" size="small" danger icon={<PauseCircleOutlined />}
          onClick={() => { handleAction(job.id, 'cancel'); }}
        >
          Stop
        </Button>
      )
    }

    // Worker/rate settings — show for states where fetch or scrape can be triggered
    const showSettings = ['discovered', 'previewed', 'filtered', 'approved', 'previewing', 'scraping'].includes(s)

    return (
      <div>
        {showSettings && (
          <Space size={12} style={{ marginBottom: 8 }} wrap>
            <span>
              <Text type="secondary" style={{ fontSize: 12 }}>Workers: </Text>
              <InputNumber size="small" min={1} max={10} style={{ width: 60 }}
                value={getJobSetting(job.id, 'max_workers', 4)}
                onChange={v => updateJobSetting(job.id, 'max_workers', v || 4)}
                disabled={isActive}
              />
            </span>
            <span>
              <Text type="secondary" style={{ fontSize: 12 }}>Rate limit: </Text>
              <InputNumber size="small" min={0.5} max={10} step={0.5} style={{ width: 65 }}
                value={getJobSetting(job.id, 'rate_limit', 1.5)}
                onChange={v => updateJobSetting(job.id, 'rate_limit', v || 1.5)}
                disabled={isActive}
              /> <Text type="secondary" style={{ fontSize: 12 }}>sec</Text>
            </span>
          </Space>
        )}
        <Space size="small" wrap>{buttons}</Space>
      </div>
    )
  }

  const renderLogViewer = (job) => {
    if (!showLogs[job.id]) return null
    const lines = logLines[job.id] || []
    return (
      <div style={{ marginTop: 8 }}>
        <div style={{
          background: '#1e1e1e', color: '#d4d4d4', fontFamily: 'Consolas, monospace',
          fontSize: 12, padding: '8px 12px', borderRadius: 6, maxHeight: 300,
          overflowY: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.6,
        }}
        ref={el => { if (el) el.scrollTop = el.scrollHeight }}
        >
          {lines.length === 0
            ? <span style={{ color: '#888' }}>No log output yet...</span>
            : lines.map((line, i) => {
                let color = '#d4d4d4'
                if (line.includes('[ERROR]')) color = '#f44747'
                else if (line.includes('[WARNING]')) color = '#cca700'
                else if (line.includes('complete') || line.includes('Complete')) color = '#6a9955'
                return <div key={i} style={{ color }}>{line}</div>
              })
          }
        </div>
      </div>
    )
  }

  const renderReviewTable = (job) => {
    const items = reviewData[job.id]
    if (!items) return null

    const changes = approvalChanges[job.id] || {}
    const relevant = items.filter(i => {
      if (i.url in changes) return changes[i.url]
      return i.relevant
    })

    const columns = [
      {
        title: 'Include', width: 70, align: 'center',
        render: (_, item) => {
          const current = item.url in changes ? changes[item.url] : item.relevant
          return (
            <Switch size="small" checked={current}
              onChange={v => toggleOverride(job.id, item.url, v)} />
          )
        }
      },
      {
        title: 'Title', dataIndex: 'title', ellipsis: true,
        render: (v, item) => (
          <Tooltip title={item.body?.slice(0, 300) || item.snippet}>
            <Text>{v}</Text>
          </Tooltip>
        ),
      },
      {
        title: 'Score', dataIndex: 'relevance_score', width: 70, align: 'right',
        render: v => <Text type={v >= 0.5 ? 'success' : 'secondary'}>{(v || 0).toFixed(2)}</Text>
      },
      {
        title: 'Reason', dataIndex: 'reason', ellipsis: true, width: 200,
        render: v => <Text type="secondary" style={{ fontSize: 12 }}>{v}</Text>
      },
      {
        title: 'Comments', width: 90, align: 'right',
        render: (_, item) => item.top_comments?.length || 0,
      },
    ]

    return (
      <div style={{ marginTop: 8 }}>
        <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text type="secondary">{relevant.length} / {items.length} items selected</Text>
          <Space>
            <Button size="small" onClick={() => {
              const all = {}; items.forEach(i => { all[i.url] = true })
              setApprovalChanges(prev => ({ ...prev, [job.id]: all }))
            }}>Select All</Button>
            <Button size="small" onClick={() => {
              const none = {}; items.forEach(i => { none[i.url] = false })
              setApprovalChanges(prev => ({ ...prev, [job.id]: none }))
            }}>Deselect All</Button>
            <Button type="primary" size="small" icon={<CheckOutlined />}
              onClick={() => submitApprovals(job.id)}>
              Approve & Continue
            </Button>
          </Space>
        </div>
        <Table
          dataSource={items} columns={columns} rowKey="url" size="small"
          pagination={{ pageSize: 20, showSizeChanger: true }}
          scroll={{ y: 400 }}
        />
      </div>
    )
  }

  const STAGE_COLORS = { discovered: 'default', fetched: 'blue', irrelevant: 'orange', relevant: 'green', scraped: 'purple' }
  const STAGE_LABELS = { discovered: 'Discovered', fetched: 'Fetched', irrelevant: 'Irrelevant', relevant: 'Relevant', scraped: 'Scraped' }

  const renderExplorer = (job) => {
    if (!showExplorer[job.id]) return null
    const data = explorerData[job.id] || { items: [], total: 0, page: 1, per_page: 15, stage_counts: {} }
    const loading = explorerLoading[job.id]
    const f = explorerFilter[job.id] || {}
    const expanded = explorerExpanded[job.id] || new Set()
    const counts = data.stage_counts || {}

    const updateFilter = (patch) => {
      const newF = { ...f, ...patch }
      setExplorerFilter(prev => ({ ...prev, [job.id]: newF }))
      fetchExplorer(job.id, 1, newF)
    }

    const columns = [
      {
        title: 'Stage', dataIndex: 'stage', width: 95, align: 'center',
        render: v => <Tag color={STAGE_COLORS[v] || 'default'} size="small">{STAGE_LABELS[v] || v}</Tag>,
      },
      {
        title: 'Title', dataIndex: 'title', ellipsis: true,
        render: (v, item) => (
          <a href={item.url?.replace('old.reddit.com', 'www.reddit.com')} target="_blank" rel="noreferrer"
            style={{ fontSize: 13 }}>{v}</a>
        ),
      },
      { title: 'Subreddit', dataIndex: 'subreddit', width: 130,
        render: v => <Tag size="small">{v}</Tag> },
      { title: 'Score', dataIndex: 'score', width: 70, align: 'right' },
      { title: 'Comments', dataIndex: 'num_comments', width: 90, align: 'right' },
      {
        title: 'Relevance', width: 80, align: 'right',
        render: (_, item) => item.relevance_score != null
          ? <Text type={item.relevance_score >= 0.5 ? 'success' : 'secondary'}>{item.relevance_score.toFixed(2)}</Text>
          : <Text type="secondary">—</Text>
      },
    ]

    // Stage filter options with counts
    const stageOptions = [
      { value: 'all', label: `All (${Object.values(counts).reduce((a, b) => a + b, 0)})` },
      ...Object.entries(STAGE_LABELS).map(([k, label]) => ({
        value: k, label: `${label} (${counts[k] || 0})`,
      })),
    ]

    return (
      <div style={{ marginTop: 12 }}>
        <Card size="small" style={{ background: '#fafbfc' }}
          title={<Text style={{ fontSize: 13 }}><SearchOutlined /> Data Explorer — {data.total} items</Text>}
        >
          <Space size={8} style={{ marginBottom: 10 }} wrap>
            <Select size="small" style={{ width: 160 }} value={f.stage || 'all'}
              onChange={v => updateFilter({ stage: v })}
              options={stageOptions}
            />
            <Select size="small" style={{ width: 130 }} value={f.sort_by || 'score'}
              onChange={v => updateFilter({ sort_by: v })}
              options={[
                { value: 'score', label: 'Sort: Score' },
                { value: 'num_comments', label: 'Sort: Comments' },
                { value: 'title', label: 'Sort: Title' },
                { value: 'subreddit', label: 'Sort: Subreddit' },
                { value: 'stage', label: 'Sort: Stage' },
              ]}
            />
            <Button size="small"
              onClick={() => updateFilter({ sort_dir: (f.sort_dir || 'desc') === 'desc' ? 'asc' : 'desc' })}
            >
              {(f.sort_dir || 'desc') === 'desc' ? '↓ Desc' : '↑ Asc'}
            </Button>
            <Input.Search size="small" placeholder="Search title / body / subreddit..." style={{ width: 260 }}
              allowClear
              onSearch={v => updateFilter({ q: v })}
            />
          </Space>
          <Table
            dataSource={data.items} columns={columns} rowKey="url" size="small"
            loading={loading}
            pagination={{
              current: data.page, pageSize: data.per_page, total: data.total,
              showSizeChanger: false, showTotal: (tot, range) => `${range[0]}-${range[1]} of ${tot}`,
              onChange: (p) => fetchExplorer(job.id, p),
            }}
            expandable={{
              expandedRowKeys: [...expanded],
              onExpand: (expanded_flag, record) => {
                setExplorerExpanded(prev => {
                  const s = new Set(prev[job.id] || [])
                  if (expanded_flag) s.add(record.url); else s.delete(record.url)
                  return { ...prev, [job.id]: s }
                })
              },
              expandedRowRender: (item) => (
                <div style={{ padding: '4px 0' }}>
                  {item.relevance_reason && (
                    <div style={{ marginBottom: 6, fontSize: 12 }}>
                      <Text type="secondary">Filter reason: </Text>
                      <Text italic>{item.relevance_reason}</Text>
                    </div>
                  )}
                  {item.body ? (
                    <>
                      <Text strong style={{ fontSize: 12 }}>Post body:</Text>
                      <div style={{
                        background: '#fff', border: '1px solid #e8e8e8', borderRadius: 4,
                        padding: '8px 12px', marginTop: 4, marginBottom: 8,
                        maxHeight: 300, overflowY: 'auto', whiteSpace: 'pre-wrap',
                        fontSize: 13, lineHeight: 1.5,
                      }}>
                        {item.body}
                      </div>
                    </>
                  ) : (
                    <Text type="secondary" italic>No body content fetched yet</Text>
                  )}
                  {item.top_comments?.length > 0 && (
                    <>
                      <Text strong style={{ fontSize: 12, marginTop: 8, display: 'block' }}>
                        Top comments ({item.top_comments.length}):
                      </Text>
                      {item.top_comments.map((c, i) => (
                        <div key={i} style={{
                          background: '#f6f8fa', border: '1px solid #e8e8e8', borderRadius: 4,
                          padding: '6px 10px', marginTop: 4, fontSize: 12,
                          lineHeight: 1.4, whiteSpace: 'pre-wrap',
                        }}>
                          {c}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              ),
            }}
          />
        </Card>
      </div>
    )
  }

  return (
    <div>
      <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text strong>Scrape Jobs</Text>
        <Button size="small" icon={<ReloadOutlined />} onClick={loadJobs}>Refresh</Button>
      </div>

      {jobs.length === 0 ? (
        <Alert message="No jobs yet. Create one in the Data Sources tab." type="info" showIcon />
      ) : (
        <Collapse accordion>
          {jobs.map(job => {
            const cfg = job.config || {}
            const sources = [
              ...(cfg.subreddits || []).filter(Boolean).map(s => `r/${s}`),
              ...(cfg.search_queries || []).filter(Boolean),
            ]
            return (
            <Panel
              key={job.id}
              header={
                <Space size={6} wrap>
                  <Badge status={
                    job.status === 'done' ? 'success' : job.status === 'failed' ? 'error' :
                    job.status.includes('ing') ? 'processing' : 'default'
                  } />
                  <Text code>{job.id.slice(0, 8)}</Text>
                  <Tag color={STATUS_COLORS[job.status] || 'default'}>{STATUS_LABELS[job.status] || job.status}</Tag>
                  <Text type="secondary">
                    D:{job.total_discovered} → F:{job.total_fetched || 0} → R:{job.total_relevant} → S:{job.total_scraped}
                  </Text>
                  {sources.length > 0 && (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      [{sources.slice(0, 3).join(', ')}{sources.length > 3 ? ` +${sources.length - 3}` : ''}]
                    </Text>
                  )}
                  {job.error_message && <Tag color="red">{job.error_message.slice(0, 40)}</Tag>}
                </Space>
              }
            >
              {renderPhaseSteps(job)}

              {/* Phase guidance */}
              {PHASE_GUIDANCE[job.status] && (
                <Alert
                  type={PHASE_GUIDANCE[job.status].type}
                  message={PHASE_GUIDANCE[job.status].msg}
                  showIcon icon={<InfoCircleOutlined />}
                  style={{ marginBottom: 12 }}
                  banner
                />
              )}

              {/* Job config summary */}
              {sources.length > 0 && (
                <div style={{ marginBottom: 8 }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>Sources: </Text>
                  <Space size={4} wrap>
                    {(cfg.subreddits || []).filter(Boolean).map(s => <Tag key={s} size="small">r/{s}</Tag>)}
                    {(cfg.search_queries || []).filter(Boolean).map(q => <Tag key={q} color="blue" size="small">{q}</Tag>)}
                    {cfg.sort && <Tag color="default" size="small">sort: {cfg.sort}</Tag>}
                    {cfg.max_posts_per_search > 0 && <Tag color="default" size="small">max {cfg.max_posts_per_search}/query</Tag>}
                  </Space>
                  {job.created_at && (
                    <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
                      Created: {job.created_at.split('T')[0]}
                    </Text>
                  )}
                </div>
              )}

              {/* Topic / aspect editor — show before filter step */}
              {['discovered', 'previewed'].includes(job.status) && (() => {
                const proj = projects?.find(p => p.id === job.project_id)
                const currentTopics = editingTopics[job.id] || cfg.filter_topics || proj?.aspect_categories || []
                const ensureEditing = () => {
                  if (!editingTopics[job.id]) setEditingTopics(prev => ({ ...prev, [job.id]: [...currentTopics] }))
                }
                return (
                <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}
                  title={<Text style={{ fontSize: 13 }}>Filter Topics / Aspects</Text>}
                  extra={<Button size="small" type="primary" onClick={() => handleSaveTopics(job.id)}>Save Topics</Button>}
                >
                  <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
                    These topics guide the LLM when deciding which threads are relevant. Edit before running the filter.
                  </Paragraph>
                  <Space size={4} wrap style={{ marginBottom: 8 }}>
                    {currentTopics.map(t => (
                      <Tag key={t} closable onClose={() => {
                        ensureEditing()
                        setEditingTopics(prev => ({ ...prev, [job.id]: (prev[job.id] || currentTopics).filter(x => x !== t) }))
                      }}>
                        {t}
                      </Tag>
                    ))}
                  </Space>
                  <Input
                    size="small" placeholder="Add topic and press Enter..." style={{ width: 250 }}
                    value={topicInput[job.id] || ''}
                    onChange={e => setTopicInput(prev => ({ ...prev, [job.id]: e.target.value }))}
                    onPressEnter={() => {
                      const val = (topicInput[job.id] || '').trim()
                      if (!val) return
                      ensureEditing()
                      setEditingTopics(prev => {
                        const list = prev[job.id] || [...currentTopics]
                        return { ...prev, [job.id]: list.includes(val) ? list : [...list, val] }
                      })
                      setTopicInput(prev => ({ ...prev, [job.id]: '' }))
                    }}
                  />
                </Card>
                )
              })()}

              {/* Filter Prompt override — show before filter step */}
              {['discovered', 'previewed'].includes(job.status) && (() => {
                const currentPrompt = editingFilterPrompt[job.id] !== undefined
                  ? editingFilterPrompt[job.id]
                  : (cfg.filter_prompt || '')
                return (
                <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}
                  title={<Text style={{ fontSize: 13 }}>Filter Prompt (Override)</Text>}
                  extra={<Button size="small" type="primary" onClick={() => handleSaveFilterPrompt(job.id)}>Save Prompt</Button>}
                >
                  <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
                    Optional custom instructions for the LLM relevance filter. Overrides the default set in Data Sources.
                  </Paragraph>
                  <Input.TextArea
                    rows={3}
                    placeholder="e.g. Focus on customer complaints about digital banking onboarding..."
                    value={currentPrompt}
                    onChange={e => setEditingFilterPrompt(prev => ({ ...prev, [job.id]: e.target.value }))}
                  />
                </Card>
                )
              })()}

              <div style={{ marginBottom: 12 }}>
                <Space split={<Divider type="vertical" />}>
                  <Text>Discovered: <Text strong>{job.total_discovered}</Text>
                    {job.total_sources > 0 && (
                      <Text type="secondary"> ({job.sources_completed}/{job.total_sources} sources)</Text>
                    )}
                  </Text>
                  <Text>Fetched: <Text strong>{job.total_fetched || 0}</Text>{job.total_discovered > 0 && <Text type="secondary"> / {job.total_discovered}</Text>}</Text>
                  <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                  <Text>Scraped: <Text strong>{job.total_scraped}</Text></Text>
                </Space>
                {['discovering'].includes(job.status) && job.total_sources > 0 && (
                  <Progress
                    percent={Math.round((job.sources_completed / job.total_sources) * 100)}
                    size="small"
                    style={{ maxWidth: 400, marginTop: 4 }}
                    format={() => `${job.sources_completed}/${job.total_sources} sources · ${job.total_discovered} posts`}
                  />
                )}
              </div>

              {renderActions(job)}

              {/* Fork + logs row */}
              <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  size="small"
                  type={showLogs[job.id] ? 'primary' : 'default'}
                  ghost={showLogs[job.id]}
                  icon={<EyeOutlined />}
                  onClick={() => toggleLogs(job.id)}
                >
                  {showLogs[job.id] ? 'Hide Logs' : 'View Logs'}
                </Button>
                {job.total_discovered > 0 && (
                  <Button
                    size="small" icon={<BranchesOutlined />}
                    onClick={() => {
                      setShowFork(prev => ({ ...prev, [job.id]: !prev[job.id] }))
                      if (!forkTopics[job.id]) {
                        const proj = projects?.find(p => p.id === job.project_id)
                        setForkTopics(prev => ({ ...prev, [job.id]: [...(proj?.aspect_categories || [])] }))
                      }
                    }}
                  >
                    Fork Job
                  </Button>
                )}
                {job.total_discovered > 0 && (
                  <Button
                    size="small"
                    type={showExplorer[job.id] ? 'primary' : 'default'}
                    ghost={showExplorer[job.id]}
                    icon={<SearchOutlined />}
                    onClick={() => {
                      const willShow = !showExplorer[job.id]
                      setShowExplorer(prev => ({ ...prev, [job.id]: willShow }))
                      if (willShow && !explorerData[job.id]) fetchExplorer(job.id)
                    }}
                  >
                    {showExplorer[job.id] ? 'Hide Explorer' : 'Data Explorer'}
                  </Button>
                )}
              </div>

              {/* Fork panel */}
              {showFork[job.id] && (
                <Card size="small" style={{ marginTop: 8, background: '#f6f0ff', borderColor: '#d3adf7' }}
                  title={<Text style={{ fontSize: 13 }}><BranchesOutlined /> Fork — reuse {job.total_discovered} discovered threads with different topics</Text>}
                >
                  <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
                    Creates a new job that shares the same discovered threads. You can filter for different topics
                    without re-scraping content that overlaps. Already-scraped posts in the DB won't be re-downloaded.
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <Text strong style={{ fontSize: 12 }}>Topics for the fork:</Text>
                  </div>
                  <Space size={4} wrap style={{ marginBottom: 8 }}>
                    {(forkTopics[job.id] || []).map(t => (
                      <Tag key={t} closable onClose={() => removeTopic(job.id, t, forkTopics, setForkTopics)}>{t}</Tag>
                    ))}
                  </Space>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Input
                      size="small" placeholder="Add topic..." style={{ width: 200 }}
                      value={forkInput[job.id] || ''}
                      onChange={e => setForkInput(prev => ({ ...prev, [job.id]: e.target.value }))}
                      onPressEnter={() => addTopic(job.id, forkTopics, setForkTopics, forkInput, setForkInput)}
                    />
                    <Button type="primary" size="small" icon={<BranchesOutlined />} onClick={() => handleFork(job.id)}>
                      Create Fork
                    </Button>
                  </div>
                </Card>
              )}

              {renderLogViewer(job)}
              {reviewData[job.id] && renderReviewTable(job)}
              {renderExplorer(job)}
            </Panel>
            )
          })}
        </Collapse>
      )}
    </div>
  )
}

// =====================================================
// Analysis Tab
// =====================================================
const ANALYSIS_STEP_LABELS = {
  sentiment: 'Sentiment & Aspects',
  keywords: 'TF-IDF Keywords',
  topics: 'Topic Discovery',
  summarize: 'Summarization',
  pipeline: 'LLM Pipeline',
}

const ANALYSIS_TYPES = [
  { value: 'identification', label: 'Entity Identification', description: 'Identify which entities (companies) are discussed' },
  { value: 'sentiment', label: 'Sentiment Analysis', description: 'Post/comment/thread-level sentiment' },
  { value: 'entity_sentiment', label: 'Entity-Level Sentiment', description: 'Sentiment broken down by entity' },
  { value: 'pairwise_comparison', label: 'Pairwise Comparisons', description: 'Direct A vs B comparisons' },
  { value: 'dimension', label: 'Dimension Analysis', description: 'Score on strategic dimensions (e.g. Onboarding, UX)' },
  { value: 'topic_tagging', label: 'Topic Tagging', description: 'Assign topic tags to each thread' },
  { value: 'custom', label: 'Custom', description: 'Freeform analysis with custom prompt' },
]

const MODEL_OPTIONS = [
  { value: 'gpt-5-mini', label: 'GPT-5-mini (default)' },
  { value: 'gpt-5.4-mini', label: 'GPT-5.4-mini' },
  { value: 'gpt-4.1-mini', label: 'GPT-4.1-mini' },
  { value: 'gpt-4.1', label: 'GPT-4.1' },
  { value: 'gpt-4.1-nano', label: 'GPT-4.1-nano (fast)' },
  { value: 'gpt-5.1', label: 'GPT-5.1 (best)' },
]

const SENTIMENT_COLORS = { positive: 'green', negative: 'red', neutral: 'default', mixed: 'gold' }

// =====================================================
// Pipeline Results Viewer (Modal content)
// =====================================================
function PipelineResultsViewer({ data }) {
  const { threads, meta } = data
  const [expandedThread, setExpandedThread] = useState(null)
  const [typeFilter, setTypeFilter] = useState(null)
  const [statusFilter, setStatusFilter] = useState(null)  // 'ok' | 'error' | null
  const [searchText, setSearchText] = useState('')

  // Compute filtered analyses per thread, then filter threads that have matching analyses
  const filteredThreads = threads.map(t => {
    const matchedAnalyses = t.analyses.filter(a => {
      if (typeFilter && a.analysis_type !== typeFilter) return false
      if (statusFilter === 'ok' && a.error) return false
      if (statusFilter === 'error' && !a.error) return false
      return true
    })
    return { ...t, _matchedAnalyses: matchedAnalyses }
  }).filter(t => {
    // Must have at least one matching analysis (when filters are active)
    if ((typeFilter || statusFilter) && t._matchedAnalyses.length === 0) return false
    if (searchText) {
      const q = searchText.toLowerCase()
      if (!t.thread_title?.toLowerCase().includes(q) && !t.thread_url?.toLowerCase().includes(q)) return false
    }
    return true
  })

  const totalMatchedAnalyses = filteredThreads.reduce((sum, t) => sum + t._matchedAnalyses.length, 0)

  // Render a single analysis result in a readable way
  const renderResult = (analysis) => {
    const { analysis_type, result, error } = analysis
    if (error) return <Alert type="error" message={error} style={{ marginBottom: 8 }} />
    if (!result || Object.keys(result).length === 0) return <Text type="secondary">No output</Text>

    switch (analysis_type) {
      case 'sentiment': return <SentimentResultView result={result} />
      case 'identification': return <IdentificationResultView result={result} />
      case 'entity_sentiment': return <EntitySentimentResultView result={result} />
      case 'pairwise_comparison': return <PairwiseResultView result={result} />
      case 'dimension': return <DimensionResultView result={result} />
      case 'topic_tagging': return <TopicTaggingResultView result={result} />
      default: return (
        <pre style={{ fontSize: 11, maxHeight: 250, overflow: 'auto', background: '#fafafa', padding: 8, borderRadius: 4, margin: 0 }}>
          {JSON.stringify(result, null, 2)}
        </pre>
      )
    }
  }

  return (
    <div>
      {/* Meta-analysis summary */}
      <Card size="small" style={{ marginBottom: 16, background: '#f6ffed', borderColor: '#b7eb8f' }}>
        <Space size={24} wrap>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Threads</Text>
            <div><Text strong style={{ fontSize: 20 }}>{meta.total_threads}</Text></div>
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Results</Text>
            <div>
              <Text strong style={{ fontSize: 20, color: '#52c41a' }}>{meta.total_ok}</Text>
              {meta.total_errors > 0 && <Text type="danger" style={{ fontSize: 14, marginLeft: 4 }}>+{meta.total_errors} errors</Text>}
            </div>
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Avg Sentiment</Text>
            <div>
              <Text strong style={{ fontSize: 20, color: meta.avg_sentiment_score >= 0 ? '#52c41a' : '#ff4d4f' }}>
                {meta.avg_sentiment_score > 0 ? '+' : ''}{meta.avg_sentiment_score}
              </Text>
            </div>
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Sentiment Distribution</Text>
            <div>
              {Object.entries(meta.sentiment_distribution || {}).map(([label, cnt]) => (
                <Tag key={label} color={SENTIMENT_COLORS[label] || 'default'} style={{ marginBottom: 2 }}>
                  {label}: {cnt}
                </Tag>
              ))}
            </div>
          </div>
        </Space>

        {/* By analysis type */}
        <Divider style={{ margin: '8px 0' }} />
        <Space size={16} wrap>
          {Object.entries(meta.type_counts || {}).map(([type, counts]) => (
            <Tag key={type} color="blue" style={{ cursor: 'pointer' }}
              onClick={() => setTypeFilter(typeFilter === type ? null : type)}>
              {ANALYSIS_TYPES.find(t => t.value === type)?.label || type}: {counts.ok}
              {counts.error > 0 && <Text type="danger"> +{counts.error}err</Text>}
            </Tag>
          ))}
        </Space>

        {/* Top entities & topics */}
        {(meta.top_entities?.length > 0 || meta.top_topics?.length > 0) && (
          <>
            <Divider style={{ margin: '8px 0' }} />
            <Space size={24} wrap align="start">
              {meta.top_entities?.length > 0 && (
                <div>
                  <Text type="secondary" style={{ fontSize: 11 }}>Top Entities</Text>
                  <div style={{ marginTop: 4 }}>
                    {meta.top_entities.slice(0, 10).map(e => (
                      <Tag key={e.name} style={{ marginBottom: 2 }}>
                        {e.name} <Text type="secondary">({e.count})</Text>
                        {e.avg_score !== 0 && (
                          <Text style={{ color: e.avg_score >= 0 ? '#52c41a' : '#ff4d4f', marginLeft: 4, fontSize: 11 }}>
                            {e.avg_score > 0 ? '+' : ''}{e.avg_score}
                          </Text>
                        )}
                      </Tag>
                    ))}
                  </div>
                </div>
              )}
              {meta.top_topics?.length > 0 && (
                <div>
                  <Text type="secondary" style={{ fontSize: 11 }}>Top Topics</Text>
                  <div style={{ marginTop: 4 }}>
                    {meta.top_topics.slice(0, 10).map(t => (
                      <Tag key={t.tag} color="purple" style={{ marginBottom: 2 }}>
                        {t.tag} <Text type="secondary">({t.count})</Text>
                      </Tag>
                    ))}
                  </div>
                </div>
              )}
              {meta.dimension_summary?.length > 0 && (
                <div>
                  <Text type="secondary" style={{ fontSize: 11 }}>Dimensions (avg)</Text>
                  <div style={{ marginTop: 4 }}>
                    {meta.dimension_summary.map(d => (
                      <Tag key={d.name} color="cyan" style={{ marginBottom: 2 }}>
                        {d.name}: {d.avg_score}/5 <Text type="secondary">({d.count})</Text>
                      </Tag>
                    ))}
                  </div>
                </div>
              )}
            </Space>
          </>
        )}
      </Card>

      {/* Filters */}
      <Space style={{ marginBottom: 12 }} wrap>
        <Input size="small" prefix={<SearchOutlined />} placeholder="Search threads..."
          value={searchText} onChange={e => setSearchText(e.target.value)} style={{ width: 250 }} allowClear />
        <Select size="small" style={{ width: 200 }} placeholder="Filter by type" allowClear
          value={typeFilter} onChange={v => setTypeFilter(v || null)}
          options={Object.entries(meta.type_counts || {}).map(([type, counts]) => ({
            value: type,
            label: `${ANALYSIS_TYPES.find(t => t.value === type)?.label || type} (${counts.ok + counts.error})`,
          }))}
        />
        <Select size="small" style={{ width: 120 }} placeholder="Status" allowClear
          value={statusFilter} onChange={v => setStatusFilter(v || null)}
          options={[
            { value: 'ok', label: 'OK only' },
            { value: 'error', label: 'Errors only' },
          ]}
        />
        {(typeFilter || statusFilter) && (
          <Button size="small" type="link" onClick={() => { setTypeFilter(null); setStatusFilter(null) }}>Clear filters</Button>
        )}
        <Text type="secondary" style={{ fontSize: 12 }}>
          {filteredThreads.length} threads, {totalMatchedAnalyses} analyses
          {(typeFilter || statusFilter) && ` (filtered from ${threads.length} threads)`}
        </Text>
      </Space>

      {/* Thread list */}
      <Table
        dataSource={filteredThreads}
        rowKey="thread_key"
        size="small"
        pagination={{ pageSize: 20, size: 'small', showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100] }}
        expandable={{
          expandedRowKeys: expandedThread ? [expandedThread] : [],
          onExpand: (expanded, record) => setExpandedThread(expanded ? record.thread_key : null),
          expandedRowRender: record => (
            <div style={{ padding: '4px 0' }}>
              {record._matchedAnalyses.map(a => (
                <Card key={a.id} size="small" style={{ marginBottom: 8 }}
                  title={
                    <Space size={8}>
                      <Tag color="blue">{ANALYSIS_TYPES.find(t => t.value === a.analysis_type)?.label || a.analysis_type}</Tag>
                      <Text type="secondary" style={{ fontSize: 11 }}>Model: {a.model_used}</Text>
                      {a.error ? <Tag color="red">Error</Tag> : <Tag color="green">OK</Tag>}
                    </Space>
                  }
                >
                  {renderResult(a)}
                </Card>
              ))}
              {record._matchedAnalyses.length === 0 && <Text type="secondary">No matching analyses</Text>}
            </div>
          ),
        }}
        columns={[
          { title: 'Thread', dataIndex: 'thread_title', ellipsis: true,
            render: (v, r) => (
              <div>
                <a href={r.thread_url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 500 }}>
                  {v || r.thread_url || `Post #${r.raw_post_id}`}
                </a>
              </div>
            )
          },
          { title: 'Analyses', width: 80, align: 'center',
            render: (_, r) => <Text strong>{r._matchedAnalyses.length}{r._matchedAnalyses.length !== r.analysis_count ? `/${r.analysis_count}` : ''}</Text> },
          { title: 'Types', width: 300, render: (_, r) => (
            <Space size={2} wrap>
              {[...new Set(r._matchedAnalyses.map(a => a.analysis_type))].map(t => (
                <Tag key={t} color="blue" style={{ fontSize: 11 }}>
                  {ANALYSIS_TYPES.find(at => at.value === t)?.label || t}
                </Tag>
              ))}
            </Space>
          )},
          { title: 'Status', width: 80, align: 'center',
            render: (_, r) => {
              const errCnt = r._matchedAnalyses.filter(a => a.error).length
              return errCnt > 0
                ? <Text type="danger">{errCnt}/{r._matchedAnalyses.length} err</Text>
                : <Tag color="green">All OK</Tag>
            }
          },
        ]}
      />
    </div>
  )
}

// --- Typed result sub-views ---
function SentimentResultView({ result }) {
  // New schema: items array with source_type
  const items = result.items || []
  // Backward compat: old schema
  if (items.length === 0 && (result.thread_sentiment || result.post_sentiment)) {
    const ts = result.thread_sentiment || {}
    const ps = result.post_sentiment || {}
    return (
      <div>
        <Tag color={SENTIMENT_COLORS[ts.label]}>{ts.label}</Tag>
        <Text style={{ fontSize: 12 }}>score: {ts.score}</Text>
        {ts.summary && <Paragraph style={{ fontSize: 11, margin: '4px 0 0' }}>{ts.summary}</Paragraph>}
      </div>
    )
  }

  const SOURCE_TYPE_COLORS = { thread: 'geekblue', poster: 'purple', comment: 'default' }
  const threadItem = items.find(i => i.source_type === 'thread')
  const posterItem = items.find(i => i.source_type === 'poster')
  const commentItems = items.filter(i => i.source_type === 'comment')

  const renderItem = (item, showType = false) => (
    <div style={{ marginBottom: 6 }}>
      <Space size={4} wrap>
        {showType && <Tag color={SOURCE_TYPE_COLORS[item.source_type]}>{item.source_type}</Tag>}
        <Tag color={SENTIMENT_COLORS[item.label]}>{item.label}</Tag>
        <Text style={{ fontSize: 12 }}>score: {item.score}</Text>
        {item.author && <Text type="secondary" style={{ fontSize: 11 }}>by {item.author}</Text>}
        {item.comment_id && <Text code style={{ fontSize: 10 }}>{item.comment_id}</Text>}
      </Space>
      {item.tags?.length > 0 && (
        <div style={{ marginTop: 2 }}>
          {item.tags.map(t => <Tag key={t} color="orange" style={{ fontSize: 10 }}>{t}</Tag>)}
        </div>
      )}
      {item.emotions?.length > 0 && <div><Text type="secondary" style={{ fontSize: 10 }}>{item.emotions.join(', ')}</Text></div>}
      {item.summary && <Paragraph style={{ fontSize: 11, margin: '2px 0 0', maxWidth: 600 }}>{item.summary}</Paragraph>}
    </div>
  )

  return (
    <div>
      {threadItem && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Thread Overall</Text>
          {renderItem(threadItem)}
        </div>
      )}
      {posterItem && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Poster (OP)</Text>
          {renderItem(posterItem)}
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Comments ({commentItems.length})</Text>
          <div style={{ marginTop: 4 }}>
            {commentItems.map((c, i) => (
              <div key={c.comment_id || i} style={{ paddingLeft: 8, borderLeft: '2px solid #f0f0f0', marginBottom: 4 }}>
                {renderItem(c)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function IdentificationResultView({ result }) {
  const items = result.items || []
  if (items.length === 0) {
    // Backward compat: old schema
    const te = result.thread_entities || []
    if (te.length === 0) return <Text type="secondary">No entities identified</Text>
    return <div>{te.map((e, i) => <Tag key={i}>{e.name} <Text type="secondary">({e.type}, {e.mentions})</Text></Tag>)}</div>
  }
  const threadItems = items.filter(it => it.source_type === 'thread')
  const posterItems = items.filter(it => it.source_type === 'poster')
  const commentItems = items.filter(it => it.source_type === 'comment')
  const renderItem = (it, i) => (
    <div key={i} style={{ marginBottom: 6, paddingLeft: 8, borderLeft: '2px solid #d9d9d9' }}>
      {it.author && <Text type="secondary" style={{ fontSize: 10 }}>{it.author}</Text>}
      {it.comment_id && <Text code style={{ fontSize: 10, marginLeft: 4 }}>{it.comment_id}</Text>}
      <div>
        {(it.entities || []).map((e, j) => (
          <Tag key={j}>{e.name} <Text type="secondary">({e.type}, {e.mentions})</Text></Tag>
        ))}
      </div>
      {(it.topics || []).length > 0 && (
        <div>{it.topics.map((t, j) => <Tag key={j} color="purple">{t}</Tag>)}</div>
      )}
      {Object.keys(it.entity_topics || {}).length > 0 && (
        <div style={{ marginTop: 2 }}>
          {Object.entries(it.entity_topics).map(([ent, tops]) => (
            <span key={ent} style={{ marginRight: 8 }}>
              <Text strong style={{ fontSize: 11 }}>{ent}:</Text>{' '}
              {tops.map((t, j) => <Tag key={j} color="blue" style={{ fontSize: 10 }}>{t}</Tag>)}
            </span>
          ))}
        </div>
      )}
    </div>
  )
  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread (aggregated)</Text>
          {threadItems.map(renderItem)}
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster</Text>
          {posterItems.map(renderItem)}
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Comments ({commentItems.length})</Text>
          {commentItems.map(renderItem)}
        </div>
      )}
    </div>
  )
}

function EntitySentimentResultView({ result }) {
  const items = result.items || []
  if (items.length === 0) {
    // Backward compat: old schema
    const te = result.thread_entity_sentiments || []
    if (te.length === 0) return <Text type="secondary">No entity sentiment</Text>
    return (
      <Table dataSource={te} rowKey={(_, i) => i} size="small" pagination={false}
        columns={[
          { title: 'Entity', dataIndex: 'entity', width: 150 },
          { title: 'Sentiment', dataIndex: 'sentiment', width: 100,
            render: v => <Tag color={SENTIMENT_COLORS[v]}>{v}</Tag> },
          { title: 'Score', dataIndex: 'score', width: 70 },
          { title: 'Context', dataIndex: 'context', ellipsis: true },
        ]}
      />
    )
  }
  const threadItems = items.filter(it => it.source_type === 'thread')
  const posterItems = items.filter(it => it.source_type === 'poster')
  const commentItems = items.filter(it => it.source_type === 'comment')
  const columns = [
    { title: 'Entity', dataIndex: 'entity', width: 130 },
    { title: 'Sentiment', dataIndex: 'sentiment', width: 90,
      render: v => <Tag color={SENTIMENT_COLORS[v]}>{v}</Tag> },
    { title: 'Score', dataIndex: 'score', width: 60 },
    { title: 'Tags', width: 140, render: (_, r) => (
      <Space size={2} wrap>
        {(r.tags || []).map(t => <Tag key={t} style={{ fontSize: 10 }}>{t}</Tag>)}
      </Space>
    )},
    { title: 'Context', dataIndex: 'context', ellipsis: true },
  ]
  const commentCols = [
    { title: 'Author', dataIndex: 'author', width: 100 },
    { title: 'ID', dataIndex: 'comment_id', width: 90, render: v => <Text code style={{ fontSize: 10 }}>{v}</Text> },
    ...columns,
  ]
  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread (aggregated)</Text>
          <Table dataSource={threadItems} rowKey={(_, i) => `t${i}`} size="small" pagination={false} columns={columns} />
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster</Text>
          <Table dataSource={posterItems} rowKey={(_, i) => `p${i}`} size="small" pagination={false} columns={columns} />
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Comments ({commentItems.length})</Text>
          <Table dataSource={commentItems} rowKey={(_, i) => `c${i}`} size="small" pagination={false} columns={commentCols} />
        </div>
      )}
    </div>
  )
}

function PairwiseResultView({ result }) {
  const comps = result.comparisons || []
  if (comps.length === 0) return <Text type="secondary">No comparisons</Text>

  const cols = [
    { title: 'A', dataIndex: 'entity_a', width: 120 },
    { title: 'B', dataIndex: 'entity_b', width: 120 },
    { title: 'Dimension', dataIndex: 'dimension', width: 120 },
    { title: 'Winner', dataIndex: 'winner', width: 120,
      render: v => <Text strong>{v}</Text> },
    { title: 'Delta', dataIndex: 'score_delta', width: 70,
      render: v => <Text style={{ color: v > 0 ? '#52c41a' : v < 0 ? '#ff4d4f' : undefined }}>{v > 0 ? '+' : ''}{v}</Text> },
    { title: 'Evidence', dataIndex: 'evidence', ellipsis: true },
  ]

  const hasSourceType = comps.some(c => !!c.source_type)
  if (!hasSourceType) {
    return (
      <Table dataSource={comps} rowKey={(_, i) => i} size="small" pagination={false}
        columns={cols}
      />
    )
  }

  const threadItems = comps.filter(c => c.source_type === 'thread')
  const posterItems = comps.filter(c => c.source_type === 'poster')
  const commentItems = comps.filter(c => c.source_type === 'comment')

  const commentCols = [
    { title: 'Author', dataIndex: 'author', width: 100 },
    { title: 'ID', dataIndex: 'comment_id', width: 100, render: v => <Text code style={{ fontSize: 10 }}>{v}</Text> },
    ...cols,
  ]

  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread Comparisons</Text>
          <Table dataSource={threadItems} rowKey={(_, i) => `t${i}`} size="small" pagination={false}
            columns={cols}
          />
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster Comparisons</Text>
          <Table dataSource={posterItems} rowKey={(_, i) => `p${i}`} size="small" pagination={false}
            columns={cols}
          />
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Comment Comparisons ({commentItems.length})</Text>
          <Table dataSource={commentItems} rowKey={(_, i) => `c${i}`} size="small" pagination={false}
            columns={commentCols}
          />
        </div>
      )}
    </div>
  )
}

function DimensionResultView({ result }) {
  const dims = result.dimensions || []
  if (dims.length === 0) return <Text type="secondary">No dimensions</Text>
  return (
    <Table dataSource={dims} rowKey={(_, i) => i} size="small" pagination={false}
      columns={[
        { title: 'Dimension', dataIndex: 'name', width: 150 },
        { title: 'Score', dataIndex: 'score', width: 80,
          render: (v, r) => <Text strong>{v}/{r.max_score || 5}</Text> },
        { title: 'Tags', width: 150, render: (_, r) => (
          <Space size={2} wrap>
            {(r.tags || []).map(t => <Tag key={t} color="orange" style={{ fontSize: 10 }}>{t}</Tag>)}
          </Space>
        )},
        { title: 'Evidence', dataIndex: 'evidence', ellipsis: true },
        { title: 'Entity Scores', width: 220, render: (_, r) => (
          <Space size={4} wrap>
            {Object.entries(r.entity_scores || {}).filter(([, sc]) => sc != null).map(([ent, sc]) => (
              <Tag key={ent} style={{ fontSize: 10 }}>{ent}: {sc}</Tag>
            ))}
          </Space>
        )},
      ]}
    />
  )
}

function TopicTaggingResultView({ result }) {
  const items = result.items || []
  const flagged = result.flagged_comments || []
  if (items.length === 0 && flagged.length === 0) {
    // Backward compat: old schema
    const tt = result.thread_topics || []
    if (tt.length === 0) return <Text type="secondary">No topics</Text>
    return <div>{tt.map((t, i) => <Tag key={i} color="purple">{t.tag} <Text type="secondary">({(t.confidence * 100).toFixed(0)}%)</Text></Tag>)}</div>
  }
  const threadItems = items.filter(it => it.source_type === 'thread')
  const posterItems = items.filter(it => it.source_type === 'poster')
  const renderTopicItem = (it, i) => (
    <div key={i} style={{ marginBottom: 4, paddingLeft: 8, borderLeft: '2px solid #d9d9d9' }}>
      {it.author && <Text type="secondary" style={{ fontSize: 10 }}>{it.author}</Text>}
      <div>
        <Tag color="purple">{it.tag} <Text type="secondary">({(it.confidence * 100).toFixed(0)}%)</Text></Tag>
        {it.entity && <Tag color="blue">{it.entity}</Tag>}
      </div>
      {it.evidence && <Text type="secondary" style={{ fontSize: 10 }}>{it.evidence}</Text>}
    </div>
  )
  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread Topics</Text>
          {threadItems.map(renderTopicItem)}
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster Topics</Text>
          {posterItems.map(renderTopicItem)}
        </div>
      )}
      {flagged.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Important Comments ({flagged.length})</Text>
          {flagged.map((fc, i) => (
            <div key={i} style={{ marginBottom: 6, paddingLeft: 8, borderLeft: '2px solid #faad14' }}>
              <div>
                {fc.author && <Text type="secondary" style={{ fontSize: 10 }}>{fc.author}</Text>}
                {fc.comment_id && <Text code style={{ fontSize: 10, marginLeft: 4 }}>{fc.comment_id}</Text>}
              </div>
              <div style={{ fontSize: 11 }}>{fc.reason}</div>
              <div>
                {(fc.topics || []).map((t, j) => <Tag key={j} color="purple" style={{ fontSize: 10 }}>{t}</Tag>)}
                {fc.entity && <Tag color="blue" style={{ fontSize: 10 }}>{fc.entity}</Tag>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function AnalysisTab({ selectedProject, projects, loadProjects }) {
  const [running, setRunning] = useState(false)
  const [steps, setSteps] = useState(['sentiment', 'keywords', 'topics', 'summarize'])
  const [guidance, setGuidance] = useState('')
  const [guidanceDirty, setGuidanceDirty] = useState(false)
  const [showLogs, setShowLogs] = useState(false)
  const [logLines, setLogLines] = useState([])
  const [status, setStatus] = useState({ step: null, state: 'idle', steps: [], completed_steps: [] })
  const [runName, setRunName] = useState('')
  const [runs, setRuns] = useState([])
  const logPoll = useRef(null)

  // Topic management state (moved from TopicsTab)
  const [topics, setTopics] = useState([])
  const [topicsLoading, setTopicsLoading] = useState(false)
  const [editingKey, setEditingKey] = useState(null)
  const [editRecord, setEditRecord] = useState({})
  const [newTopic, setNewTopic] = useState({ name: '', group_name: '', description: '', rules_json: '' })
  const [showCreate, setShowCreate] = useState(false)
  const [uploadLoading, setUploadLoading] = useState(false)
  const csvRef = useRef(null)
  const analysisCfgRef = useRef(null)
  const [importExportBusy, setImportExportBusy] = useState(false)
  const [suggestModalOpen, setSuggestModalOpen] = useState(false)
  const [suggestSampleSize, setSuggestSampleSize] = useState(30)
  const [suggestUseAllContent, setSuggestUseAllContent] = useState(false)
  const [suggestMaxTopics, setSuggestMaxTopics] = useState(10)
  const [suggestRunning, setSuggestRunning] = useState(false)

  // --- Modular Pipeline Config State ---
  const [pipelineConfig, setPipelineConfig] = useState({ analyses: [], llm_groups: [], pipeline: 'builtin' })
  const [pipelineDirty, setPipelineDirty] = useState(false)
  const [pipelineRunning, setPipelineRunning] = useState(false)
  const [pipelineStatus, setPipelineStatus] = useState({ state: 'idle', progress: 0, total: 0 })
  const [pipelineLogs, setPipelineLogs] = useState([])
  const [showPipelineLogs, setShowPipelineLogs] = useState(false)
  const [pipelineRunName, setPipelineRunName] = useState('')
  const [pipelineResults, setPipelineResults] = useState(null)  // {threads, meta}
  const [resultsRunId, setResultsRunId] = useState(null)
  const [resultsModalOpen, setResultsModalOpen] = useState(false)
  const pipelinePoll = useRef(null)
  const [promptModal, setPromptModal] = useState({ open: false, specId: null, label: '' })
  const [promptText, setPromptText] = useState('')
  const [defaultPrompts, setDefaultPrompts] = useState({})
  const [promptsLoading, setPromptsLoading] = useState(false)
  const [usePreview, setUsePreview] = useState(false)
  const [tagFilter, setTagFilter] = useState([])  // selected TagDefinition IDs
  const [availableTags, setAvailableTags] = useState([])  // [{id, name, total_matched}]

  const project = projects?.find(p => p.id === selectedProject)

  // Sync guidance from project
  useEffect(() => {
    if (project) {
      setGuidance(project.analysis_guidance || '')
      setGuidanceDirty(false)
    }
  }, [project?.id, project?.analysis_guidance])

  useEffect(() => {
    if (selectedProject) {
      fetchStatus(); loadRuns(); loadTopics()
      // Load available tags for filtering
      api.get(`/tags/${selectedProject}`).then(res => {
        setAvailableTags((res.data || []).filter(t => t.total_matched > 0))
      }).catch(() => {})
    }
  }, [selectedProject])

  // --- Topics CRUD ---
  const loadTopics = useCallback(() => {
    if (!selectedProject) return
    setTopicsLoading(true)
    api.get('/topics/', { params: { project_id: selectedProject } })
      .then(r => setTopics(Array.isArray(r.data) ? r.data : []))
      .catch(() => setTopics([]))
      .finally(() => setTopicsLoading(false))
  }, [selectedProject])

  const handleCreateTopic = async () => {
    if (!newTopic.name.trim()) { message.warning('Topic name is required'); return }
    try {
      await api.post('/topics/', { project_id: selectedProject, ...newTopic })
      message.success('Topic created')
      setNewTopic({ name: '', group_name: '', description: '', rules_json: '' })
      setShowCreate(false)
      loadTopics()
    } catch { message.error('Failed to create topic') }
  }
  const handleSaveEdit = async (id) => {
    try {
      await api.put(`/topics/${id}`, editRecord)
      message.success('Topic updated'); setEditingKey(null); loadTopics()
    } catch { message.error('Failed to update') }
  }
  const handleDeleteTopic = async (id) => {
    try { await api.delete(`/topics/${id}`); message.success('Deleted'); loadTopics() }
    catch { message.error('Failed') }
  }
  const handleCSVUpload = async (e) => {
    const file = e.target.files?.[0]; if (!file) return; e.target.value = ''
    setUploadLoading(true)
    try {
      const fd = new FormData(); fd.append('file', file)
      const res = await api.post(`/topics/upload-csv?project_id=${selectedProject}`, fd, { headers: { 'Content-Type': 'multipart/form-data' } })
      message.success(`Uploaded: ${res.data.created} created, ${res.data.skipped} skipped`); loadTopics()
    } catch (err) { message.error(err.response?.data?.detail || 'Upload failed') }
    setUploadLoading(false)
  }
  const handleClearAll = () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    Modal.confirm({
      title: 'Clear all topics?',
      content: `This will delete all ${topics.length} topics and their post associations for this project.`,
      okText: 'Clear All', okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const res = await api.delete(`/topics/clear-all/${selectedProject}`)
          message.success(`Cleared ${res.data.deleted} topics`); loadTopics()
        } catch { message.error('Failed to clear topics') }
      },
    })
  }
  const handleExportCSV = () => {
    window.open(`${api.defaults.baseURL}/topics/export-csv?project_id=${selectedProject}`, '_blank')
  }

  const handleSuggestTopics = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    setSuggestRunning(true)
    try {
      const res = await api.post('/topics/suggest-llm', {
        project_id: selectedProject,
        sample_size: suggestSampleSize,
        include_all_content: suggestUseAllContent,
        max_topics: suggestMaxTopics,
      })
      message.success(res.data.detail || 'Topics suggested')
      setSuggestModalOpen(false)
      loadTopics()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to suggest topics')
    }
    setSuggestRunning(false)
  }

  const handleExportAnalysisConfig = () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    const tagNames = tagFilter
      .map(id => (availableTags.find(t => t.id === id) || {}).name)
      .filter(Boolean)
    const payload = {
      version: 1,
      project_id: selectedProject,
      classic: {
        steps,
        topic_configuration: {
          topics: (topics || []).map(t => ({
            name: t.name || '',
            description: t.description || '',
            group_name: t.group_name || '',
            rules_json: t.rules_json || '',
            source: t.source || 'manual',
          })),
        },
      },
      modular: {
        pipeline_config: pipelineConfig,
      },
      run_options: {
        use_preview: !!usePreview,
        tag_filter_ids: tagFilter,
        tag_filter_names: tagNames,
      },
      project: {
        analysis_guidance: guidance || '',
      },
    }

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `analysis-config-${selectedProject}.json`
    a.click()
    URL.revokeObjectURL(url)
    message.success('Analysis page config exported')
  }

  const handleImportAnalysisConfig = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!selectedProject) { message.warning('Select a project first'); return }

    setImportExportBusy(true)
    try {
      const text = await file.text()
      const cfg = JSON.parse(text)

      if (Array.isArray(cfg?.classic?.steps)) {
        setSteps(cfg.classic.steps)
      }

      if (cfg?.run_options?.use_preview != null) {
        setUsePreview(!!cfg.run_options.use_preview)
      }

      if (cfg?.run_options?.tag_filter_names?.length) {
        const idByName = new Map((availableTags || []).map(t => [String(t.name || '').toLowerCase(), t.id]))
        const ids = cfg.run_options.tag_filter_names
          .map(n => idByName.get(String(n || '').toLowerCase()))
          .filter(v => v != null)
        setTagFilter(ids)
      } else if (cfg?.run_options?.tag_filter_ids?.length) {
        setTagFilter(cfg.run_options.tag_filter_ids)
      }

      const importedPipeline = cfg?.modular?.pipeline_config
      if (importedPipeline?.analyses && importedPipeline?.llm_groups) {
        const normalized = {
          analyses: importedPipeline.analyses || [],
          llm_groups: importedPipeline.llm_groups || [],
          prefilters: importedPipeline.prefilters || [],
          pipeline: importedPipeline.pipeline || 'builtin',
          max_workers: importedPipeline.max_workers || 8,
        }
        setPipelineConfig(normalized)
        await api.put(`/jobs/pipeline-config/${selectedProject}`, normalized)
        setPipelineDirty(false)
      }

      if (cfg?.project?.analysis_guidance != null && project) {
        const nextGuidance = String(cfg.project.analysis_guidance || '')
        setGuidance(nextGuidance)
        setGuidanceDirty(false)
        await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: nextGuidance })
        loadProjects()
      }

      const importTopics = cfg?.classic?.topic_configuration?.topics
      if (Array.isArray(importTopics)) {
        await api.post('/topics/import-config', {
          project_id: selectedProject,
          replace: true,
          topics: importTopics.map(t => ({
            name: String(t?.name || '').trim(),
            description: String(t?.description || ''),
            group_name: String(t?.group_name || ''),
            rules_json: String(t?.rules_json || ''),
            source: String(t?.source || 'manual'),
          })),
        })
        loadTopics()
      }

      message.success('Analysis page config imported')
    } catch (err) {
      message.error(err?.response?.data?.detail || 'Failed to import analysis config')
    }
    setImportExportBusy(false)
  }

  const topicMenuItems = [
    { key: 'import', icon: <UploadOutlined />, label: 'Import from CSV' },
    { key: 'export', icon: <ExportOutlined />, label: 'Export to CSV', disabled: topics.length === 0 },
    { type: 'divider' },
    { key: 'refresh', icon: <ReloadOutlined />, label: 'Refresh' },
    { type: 'divider' },
    { key: 'clear', icon: <ClearOutlined />, label: 'Clear All', danger: true },
  ]
  const handleTopicMenu = ({ key }) => {
    if (key === 'import') csvRef.current?.click()
    else if (key === 'export') handleExportCSV()
    else if (key === 'refresh') loadTopics()
    else if (key === 'clear') handleClearAll()
  }

  const topicColumns = [
    { title: 'Name', dataIndex: 'name', width: 180,
      render: (v, r) => editingKey === r.id
        ? <Input size="small" value={editRecord.name} onChange={e => setEditRecord(p => ({ ...p, name: e.target.value }))} />
        : <Text strong>{v}</Text> },
    { title: 'Group', dataIndex: 'group_name', width: 130,
      render: (v, r) => editingKey === r.id
        ? <Input size="small" value={editRecord.group_name} onChange={e => setEditRecord(p => ({ ...p, group_name: e.target.value }))} />
        : v || <Text type="secondary">—</Text> },
    { title: 'Rules', dataIndex: 'rules_json', ellipsis: true,
      render: (v, r) => editingKey === r.id
        ? <Input size="small" value={editRecord.rules_json} onChange={e => setEditRecord(p => ({ ...p, rules_json: e.target.value }))} placeholder='"keyword" AND "other"' />
        : v ? <Tooltip title={v}><Tag>{v.slice(0, 40)}…</Tag></Tooltip> : <Text type="secondary">—</Text> },
    { title: 'Src', dataIndex: 'source', width: 60, render: v => <Tag color={v === 'llm' ? 'purple' : 'blue'}>{v}</Tag> },
    { title: '#', dataIndex: 'post_count', width: 50, align: 'right' },
    { title: '', width: 100, align: 'right',
      render: (_, r) => editingKey === r.id ? (
        <Space>
          <Button size="small" icon={<CheckOutlined />} type="primary" onClick={() => handleSaveEdit(r.id)} />
          <Button size="small" icon={<CloseOutlined />} onClick={() => setEditingKey(null)} />
        </Space>
      ) : (
        <Space>
          <Button size="small" icon={<EditOutlined />} onClick={() => { setEditingKey(r.id); setEditRecord({ name: r.name, group_name: r.group_name, rules_json: r.rules_json, description: r.description }) }} />
          <Popconfirm title="Delete?" onConfirm={() => handleDeleteTopic(r.id)} okButtonProps={{ danger: true }}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ) },
  ]

  // --- Runs management ---
  const loadRuns = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
      setRuns(Array.isArray(res.data) ? res.data : [])
    } catch { setRuns([]) }
  }

  const deleteRun = async (runId) => {
    try {
      await api.delete(`/jobs/analysis-runs/${runId}`)
      message.success('Run deleted')
      loadRuns()
    } catch { message.error('Failed to delete run') }
  }

  const saveGuidance = async () => {
    if (!project) return
    try {
      await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: guidance })
      setGuidanceDirty(false); message.success('Guidance saved'); loadProjects()
    } catch { message.error('Failed to save guidance') }
  }

  const fetchStatus = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/analysis-status/${selectedProject}`)
      setStatus(res.data)
      if (res.data.state === 'done' || res.data.state === 'failed') { setRunning(false); loadRuns(); refreshHeaderRuns?.() }
    } catch { /* ignore */ }
  }

  const fetchLogs = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/analysis-logs/${selectedProject}`, { params: { tail: 300 } })
      setLogLines(res.data.lines || [])
    } catch { /* ignore */ }
  }

  useEffect(() => {
    if (running || showLogs) {
      fetchStatus(); fetchLogs()
      logPoll.current = setInterval(() => { fetchStatus(); fetchLogs() }, 3000)
    }
    return () => { if (logPoll.current) clearInterval(logPoll.current) }
  }, [running, showLogs, selectedProject])

  const handleRun = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    if (steps.length === 0) { message.warning('Select at least one step'); return }
    if (guidanceDirty && project) {
      await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: guidance }); loadProjects()
    }
    setRunning(true); setShowLogs(true); setLogLines([])
    try {
      const res = await api.post('/jobs/analyze', {
        project_id: selectedProject,
        steps,
        run_name: runName || '',
        // Topic suggestion is now an explicit pre-run action in Topic Configuration.
        use_llm_topics: false,
      })
      message.success(`Analysis started: ${res.data.run_name}`)
      setRunName('')
    } catch { message.error('Failed to start analysis'); setRunning(false) }
  }

  // --- Modular Pipeline CRUD ---
  const loadPipelineConfig = useCallback(async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/pipeline-config/${selectedProject}`)
      const cfg = res.data || {}
      setPipelineConfig({
        analyses: cfg.analyses || [],
        llm_groups: cfg.llm_groups || [{ id: 1, model: 'gpt-5-mini', analyses: [] }],
        prefilters: cfg.prefilters || [],
        pipeline: cfg.pipeline || 'builtin',
        max_workers: cfg.max_workers || 8,
      })
      setPipelineDirty(false)
    } catch { /* ignore */ }
  }, [selectedProject])

  useEffect(() => { if (selectedProject) loadPipelineConfig() }, [selectedProject, loadPipelineConfig])

  const savePipelineConfig = async () => {
    if (!selectedProject) return
    try {
      await api.put(`/jobs/pipeline-config/${selectedProject}`, pipelineConfig)
      message.success('Pipeline config saved')
      setPipelineDirty(false)
    } catch (err) { message.error(err.response?.data?.detail || 'Failed to save') }
  }

  // --- Prompt edit modal helpers ---
  const loadDefaultPrompts = async () => {
    if (!selectedProject) return
    setPromptsLoading(true)
    try {
      const res = await api.get(`/jobs/pipeline-default-prompts/${selectedProject}`)
      setDefaultPrompts(res.data.prompts || {})
    } catch { /* ignore */ }
    setPromptsLoading(false)
  }

  const openPromptModal = async (specId, label) => {
    // Load fresh defaults if not loaded
    let prompts = defaultPrompts
    if (!Object.keys(defaultPrompts).length) {
      setPromptsLoading(true)
      try {
        const res = await api.get(`/jobs/pipeline-default-prompts/${selectedProject}`)
        prompts = res.data.prompts || {}
        setDefaultPrompts(prompts)
      } catch { /* ignore */ }
      setPromptsLoading(false)
    }
    const spec = pipelineConfig.analyses.find(a => a.id === specId)
    const override = spec?.config?.prompt_override || ''
    setPromptText(override || prompts[specId] || '')
    setPromptModal({ open: true, specId, label })
  }

  const savePromptOverride = () => {
    const specId = promptModal.specId
    const defaultText = defaultPrompts[specId] || ''
    // If user set it back to the default, clear the override
    const isDefault = promptText.trim() === defaultText.trim()
    updateAnalysisConfig(specId, { prompt_override: isDefault ? '' : promptText })
    setPromptModal({ open: false, specId: null, label: '' })
    message.success('Prompt saved for this analysis')
  }

  const resetPromptToDefault = () => {
    const specId = promptModal.specId
    setPromptText(defaultPrompts[specId] || '')
  }

  const updatePipelineConfig = (updates) => {
    setPipelineConfig(prev => ({ ...prev, ...updates }))
    setPipelineDirty(true)
  }

  // Toggle an analysis type on/off
  const toggleAnalysis = (type, enabled) => {
    const existing = pipelineConfig.analyses.find(a => a.id === type)
    let analyses
    if (enabled && !existing) {
      analyses = [...pipelineConfig.analyses, { id: type, type, enabled: true, config: {} }]
    } else if (!enabled && existing) {
      analyses = pipelineConfig.analyses.filter(a => a.id !== type)
    } else {
      analyses = pipelineConfig.analyses.map(a => a.id === type ? { ...a, enabled } : a)
    }
    // Auto-assign to group 1 if not in any group
    let groups = [...pipelineConfig.llm_groups]
    if (enabled && groups.length > 0) {
      const inAny = groups.some(g => g.analyses.includes(type))
      if (!inAny) {
        groups = groups.map((g, i) => i === 0 ? { ...g, analyses: [...g.analyses, type] } : g)
      }
    } else if (!enabled) {
      groups = groups.map(g => ({ ...g, analyses: g.analyses.filter(a => a !== type) }))
    }
    updatePipelineConfig({ analyses, llm_groups: groups })
  }

  // Update per-type config
  const updateAnalysisConfig = (specId, config) => {
    updatePipelineConfig({
      analyses: pipelineConfig.analyses.map(a => a.id === specId ? { ...a, config: { ...a.config, ...config } } : a),
    })
  }

  // Add/remove LLM groups
  const addGroup = () => {
    const maxId = Math.max(0, ...pipelineConfig.llm_groups.map(g => g.id))
    updatePipelineConfig({
      llm_groups: [...pipelineConfig.llm_groups, { id: maxId + 1, model: 'gpt-5-mini', analyses: [] }],
    })
  }
  const removeGroup = (gid) => {
    // Move analyses from deleted group to group 1
    const deleted = pipelineConfig.llm_groups.find(g => g.id === gid)
    let groups = pipelineConfig.llm_groups.filter(g => g.id !== gid)
    if (deleted?.analyses?.length > 0 && groups.length > 0) {
      groups = groups.map((g, i) => i === 0
        ? { ...g, analyses: [...new Set([...g.analyses, ...deleted.analyses])] }
        : g
      )
    }
    updatePipelineConfig({ llm_groups: groups })
  }
  const updateGroup = (gid, updates) => {
    updatePipelineConfig({
      llm_groups: pipelineConfig.llm_groups.map(g => g.id === gid ? { ...g, ...updates } : g),
    })
  }
  // Move an analysis from one group to another
  const moveAnalysisToGroup = (specId, fromGid, toGid) => {
    updatePipelineConfig({
      llm_groups: pipelineConfig.llm_groups.map(g => {
        if (g.id === fromGid) return { ...g, analyses: g.analyses.filter(a => a !== specId) }
        if (g.id === toGid) return { ...g, analyses: [...g.analyses, specId] }
        return g
      }),
    })
  }

  // Prefilter CRUD
  const addPrefilter = () => {
    const ids = (pipelineConfig.prefilters || []).map(p => p.id)
    let idx = 1
    while (ids.includes(`filter_${idx}`)) idx++
    const newPf = { id: `filter_${idx}`, name: `Filter ${idx}`, prompt: '', model: 'gpt-4.1-nano', threshold: 0.5 }
    updatePipelineConfig({ prefilters: [...(pipelineConfig.prefilters || []), newPf] })
  }
  const updatePrefilter = (pfId, updates) => {
    updatePipelineConfig({
      prefilters: (pipelineConfig.prefilters || []).map(p => p.id === pfId ? { ...p, ...updates } : p),
    })
  }
  const removePrefilter = (pfId) => {
    // Also clear any refs from analysis specs
    updatePipelineConfig({
      prefilters: (pipelineConfig.prefilters || []).filter(p => p.id !== pfId),
      analyses: pipelineConfig.analyses.map(a => a.prefilter === pfId ? { ...a, prefilter: '' } : a),
    })
  }

  // Run modular pipeline
  const handleRunPipeline = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    const enabledAnalyses = pipelineConfig.analyses.filter(a => a.enabled)
    if (enabledAnalyses.length === 0) { message.warning('Enable at least one analysis type'); return }
    if (pipelineDirty) await savePipelineConfig()
    setPipelineRunning(true); setShowPipelineLogs(true); setPipelineLogs([])
    try {
      const res = await api.post('/jobs/run-pipeline', {
        project_id: selectedProject,
        run_name: pipelineRunName || '',
        use_preview: usePreview,
        tag_filter: tagFilter,
      })
      message.success(`Pipeline started: ${res.data.run_name}`)
      setPipelineRunName('')
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start pipeline')
      setPipelineRunning(false)
    }
  }

  // Run both modular + classic as a single combined run
  const handleRunBoth = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    const hasModular = pipelineConfig.analyses.filter(a => a.enabled).length > 0
    const hasClassic = steps.length > 0
    if (!hasModular && !hasClassic) { message.warning('Enable at least one analysis'); return }
    if (pipelineDirty && hasModular) await savePipelineConfig()
    if (guidanceDirty && project) {
      await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: guidance }); loadProjects()
    }
    const combinedName = pipelineRunName || runName || ''
    setPipelineRunning(hasModular); setShowPipelineLogs(hasModular); setPipelineLogs([])
    setRunning(hasClassic); setShowLogs(hasClassic); setLogLines([])
    try {
      const res = await api.post('/jobs/run-combined', {
        project_id: selectedProject,
        run_name: combinedName,
        classic_steps: hasClassic ? steps : [],
        use_llm_topics: false,
        use_preview: usePreview,
        tag_filter: tagFilter,
      })
      message.success(`Combined analysis started: ${res.data.run_name}`)
      setPipelineRunName(''); setRunName('')
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start combined analysis')
      setPipelineRunning(false); setRunning(false)
    }
  }

  // Poll pipeline status + logs
  const fetchPipelineStatus = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/pipeline-status/${selectedProject}`)
      setPipelineStatus(res.data)
      if (res.data.state === 'done' || res.data.state === 'failed') {
        setPipelineRunning(false)
        loadRuns()
        if (res.data.run_id) loadPipelineResults(res.data.run_id)
      }
    } catch { /* ignore */ }
  }
  const fetchPipelineLogs = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/pipeline-logs/${selectedProject}`, { params: { tail: 300 } })
      setPipelineLogs(res.data.lines || [])
    } catch { /* ignore */ }
  }
  const loadPipelineResults = async (runId) => {
    try {
      const res = await api.get(`/jobs/pipeline-results/${runId}`)
      setPipelineResults({ threads: res.data.threads || [], meta: res.data.meta || {} })
      setResultsRunId(runId)
      setResultsModalOpen(true)
    } catch (err) {
      message.error('Failed to load pipeline results: ' + (err.response?.data?.detail || err.message))
      setPipelineResults(null)
    }
  }

  useEffect(() => {
    if (pipelineRunning || showPipelineLogs) {
      fetchPipelineStatus(); fetchPipelineLogs()
      pipelinePoll.current = setInterval(() => { fetchPipelineStatus(); fetchPipelineLogs() }, 3000)
    }
    return () => { if (pipelinePoll.current) clearInterval(pipelinePoll.current) }
  }, [pipelineRunning, showPipelineLogs, selectedProject])

  const stepOrder = ['sentiment', 'keywords', 'topics', 'summarize']
  const activeSteps = stepOrder.filter(s => steps.includes(s))
  const completedSteps = status.completed_steps || []
  let currentStepIdx = -1
  if (status.state === 'running' || status.state === 'done') {
    const si = activeSteps.indexOf(status.step)
    currentStepIdx = si >= 0 ? si : activeSteps.length
  }
  if (status.step === 'all' && status.state === 'done') currentStepIdx = activeSteps.length

  const RUN_STATUS_COLORS = { done: 'success', failed: 'error', running: 'processing', pending: 'default' }

  return (
    <div>
      {!selectedProject && (
        <Alert message="Select a project in the Projects tab first" type="warning" showIcon style={{ marginBottom: 16 }} />
      )}

      {/* 1. Project Context (compact) */}
      {project && (
        <div style={{ marginBottom: 12, fontSize: 12, padding: '6px 12px', background: '#fafafa', borderRadius: 6 }}>
          <Text type="secondary">Project context sent to LLM: </Text>
          <Tag size="small">{project.target_company || 'No company'}</Tag>
          {project.competitors?.length > 0 && (<>vs {project.competitors.map(c => <Tag key={c} size="small">{c}</Tag>)}</>)}
          {project.aspect_categories?.length > 0 && (<> | Aspects: {project.aspect_categories.map(a => <Tag key={a} size="small" color="blue">{a}</Tag>)}</>)}
        </div>
      )}

      <Card size="small" style={{ marginBottom: 12 }}>
        <Space wrap align="center" style={{ width: '100%', justifyContent: 'space-between' }}>
          <div>
            <Text strong>Thread Tag Filter</Text>
            <div><Text type="secondary" style={{ fontSize: 12 }}>Applied to modular pipeline runs from this page.</Text></div>
          </div>
          <Select size="small" mode="multiple" allowClear
            placeholder="Filter by tags"
            style={{ minWidth: 280 }}
            value={tagFilter}
            onChange={setTagFilter}
            options={availableTags.map(t => ({
              value: t.id,
              label: `${t.name} (${t.total_matched})`,
            }))}
          />
        </Space>
      </Card>
      {/* 2. Modular Analysis Pipeline */}
      <Card size="small" style={{ marginBottom: 16 }}
        title="Modular Analysis Pipeline"
        extra={
          <Space size={4}>
            {pipelineDirty && <Button size="small" type="primary" onClick={savePipelineConfig}>Save Config</Button>}
            <Dropdown menu={{ items: [
              { key: 'export', icon: <DownloadOutlined />, label: 'Export Analysis Page Config' },
              { key: 'import', icon: <UploadOutlined />, label: 'Import Analysis Page Config' },
            ], onClick: ({ key }) => {
              if (key === 'export') {
                handleExportAnalysisConfig()
              } else if (key === 'import') {
                analysisCfgRef.current?.click()
              }
            }}} trigger={['click']}>
              <Button size="small" icon={<MoreOutlined />} loading={importExportBusy} />
            </Dropdown>
            <input
              ref={analysisCfgRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              onChange={handleImportAnalysisConfig}
            />
          </Space>
        }
      >
        <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
          Configure which analyses to run per thread. Group analyses into LLM calls and choose a model per group.
          Each thread is sent once per group, with all grouped analyses combined into a single prompt.
        </Paragraph>

        {/* Analysis Types */}
        <Text strong style={{ display: 'block', marginBottom: 8 }}>Analysis Types</Text>
        <div style={{ marginBottom: 16 }}>
          {ANALYSIS_TYPES.map(at => {
            const spec = pipelineConfig.analyses.find(a => a.id === at.value)
            const enabled = spec?.enabled ?? false
            return (
              <div key={at.value} style={{ marginBottom: 8, padding: '6px 12px', background: enabled ? '#f0f7ff' : '#fafafa', borderRadius: 6, border: enabled ? '1px solid #91caff' : '1px solid #f0f0f0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Checkbox checked={enabled} onChange={e => toggleAnalysis(at.value, e.target.checked)} />
                  <Text strong style={{ minWidth: 180 }}>{at.label}</Text>
                  <Text type="secondary" style={{ fontSize: 12, flex: 1 }}>{at.description}</Text>
                  {enabled && (
                    <Tooltip title={spec?.config?.prompt_override ? 'Prompt customized' : 'Edit prompt instructions'}>
                      <Button size="small" type={spec?.config?.prompt_override ? 'primary' : 'default'}
                        ghost={!!spec?.config?.prompt_override}
                        icon={<EditOutlined />}
                        onClick={() => openPromptModal(at.value, at.label)}
                      >Prompt</Button>
                    </Tooltip>
                  )}
                  {enabled && (pipelineConfig.prefilters || []).length > 0 && (
                    <Select size="small" style={{ width: 140 }} allowClear
                      placeholder="Prefilter"
                      value={spec?.prefilter || undefined}
                      onChange={v => {
                        const analyses = pipelineConfig.analyses.map(a =>
                          a.id === at.value ? { ...a, prefilter: v || '' } : a
                        )
                        updatePipelineConfig({ analyses })
                      }}
                      options={(pipelineConfig.prefilters || []).map(pf => ({
                        value: pf.id, label: pf.name || pf.id,
                      }))}
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {/* LLM Groups */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <Text strong>LLM Call Groups</Text>
          <Button size="small" icon={<PlusOutlined />} onClick={addGroup}>Add Group</Button>
        </div>
        <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
          Analyses in the same group are sent together in one LLM call per thread (saves tokens/cost).
          Use separate groups to assign different models — e.g. fast model for identification, powerful model for comparisons.
        </Paragraph>
        {pipelineConfig.llm_groups.map((group, gi) => {
          const enabledIds = pipelineConfig.analyses.filter(a => a.enabled).map(a => a.id)
          return (
            <Card key={group.id} size="small" style={{ marginBottom: 8, background: '#fafafa' }}
              title={<Text style={{ fontSize: 13 }}>Group {group.id}</Text>}
              extra={pipelineConfig.llm_groups.length > 1 && (
                <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removeGroup(group.id)} />
              )}
            >
              <Space wrap size={8} style={{ marginBottom: 8 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>Model:</Text>
                <Select size="small" style={{ width: 200 }} value={group.model}
                  onChange={v => updateGroup(group.id, { model: v })}
                  options={MODEL_OPTIONS}
                />
              </Space>
              <div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Analyses in this group:</Text>
                <Select size="small" mode="multiple" style={{ width: '100%' }}
                  placeholder="Select analyses for this group"
                  value={group.analyses.filter(a => enabledIds.includes(a))}
                  onChange={selected => {
                    // Remove from other groups, assign to this group
                    const newGroups = pipelineConfig.llm_groups.map(g => {
                      if (g.id === group.id) return { ...g, analyses: selected }
                      return { ...g, analyses: g.analyses.filter(a => !selected.includes(a)) }
                    })
                    updatePipelineConfig({ llm_groups: newGroups })
                  }}
                  options={enabledIds.map(id => ({
                    value: id, label: ANALYSIS_TYPES.find(t => t.value === id)?.label || id,
                  }))}
                />
              </div>
            </Card>
          )
        })}

        {/* Prefilters */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, marginTop: 16 }}>
          <Text strong>Prefilters <Text type="secondary" style={{ fontWeight: 'normal', fontSize: 12 }}>(optional)</Text></Text>
          <Button size="small" icon={<PlusOutlined />} onClick={addPrefilter}>Add Prefilter</Button>
        </div>
        {(pipelineConfig.prefilters || []).length === 0 ? (
          <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
            No prefilters configured. Add prefilters to tag threads cheaply before expensive analysis.
            Assign a prefilter to an analysis type to skip threads that don't match.
          </Paragraph>
        ) : (
          <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
            Prefilters run a cheap LLM pass to tag threads before analysis. Assign prefilters to analysis types above
            to only send matching threads to expensive models.
          </Paragraph>
        )}
        {(pipelineConfig.prefilters || []).map(pf => (
          <Card key={pf.id} size="small" style={{ marginBottom: 8, background: '#fffbe6', borderColor: '#ffe58f' }}
            title={<Input size="small" style={{ width: 200, fontWeight: 600 }} value={pf.name || pf.id}
              onChange={e => updatePrefilter(pf.id, { name: e.target.value })} />}
            extra={<Button size="small" danger icon={<DeleteOutlined />} onClick={() => removePrefilter(pf.id)} />}
          >
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                  Prompt — describe what this filter should match:
                </Text>
                <Input.TextArea size="small" rows={2} style={{ width: '100%', fontFamily: 'Consolas, monospace', fontSize: 12 }}
                  placeholder="e.g. Does this thread discuss or compare banking products, credit cards, or financial services? Only pass threads with substantive discussion."
                  value={pf.prompt}
                  onChange={e => updatePrefilter(pf.id, { prompt: e.target.value })}
                />
              </div>
              <Space size={12}>
                <span>
                  <Text type="secondary" style={{ fontSize: 12 }}>Model: </Text>
                  <Select size="small" style={{ width: 150 }} value={pf.model}
                    onChange={v => updatePrefilter(pf.id, { model: v })}
                    options={MODEL_OPTIONS}
                  />
                </span>
                <span>
                  <Text type="secondary" style={{ fontSize: 12 }}>Threshold: </Text>
                  <InputNumber size="small" min={0} max={1} step={0.1} style={{ width: 80 }}
                    value={pf.threshold} onChange={v => updatePrefilter(pf.id, { threshold: v ?? 0.5 })}
                  />
                </span>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  Used by: {pipelineConfig.analyses.filter(a => a.prefilter === pf.id && a.enabled).map(a =>
                    ANALYSIS_TYPES.find(t => t.value === a.type)?.label || a.id
                  ).join(', ') || 'none'}
                </Text>
              </Space>
            </Space>
          </Card>
        ))}

        {/* Run Controls */}
        <Divider style={{ margin: '12px 0' }} />
        <Space wrap>
          <Tooltip title="Parallel LLM calls per group">
            <InputNumber size="small" min={1} max={20} style={{ width: 120 }}
              addonBefore="Workers" value={pipelineConfig.max_workers || 8}
              onChange={v => updatePipelineConfig({ max_workers: v || 8 })} />
          </Tooltip>
          <Button size="small" type={showPipelineLogs ? 'primary' : 'default'} ghost={showPipelineLogs}
            icon={<EyeOutlined />} onClick={() => { setShowPipelineLogs(!showPipelineLogs); if (!showPipelineLogs) fetchPipelineLogs() }}>
            {showPipelineLogs ? 'Hide Logs' : 'View Logs'}
          </Button>
        </Space>

        {/* Pipeline Progress */}
        {(pipelineRunning || pipelineStatus.state === 'done' || pipelineStatus.state === 'failed') && (
          <div style={{ marginTop: 12 }}>
            <Progress
              percent={pipelineStatus.total > 0 ? Math.round((pipelineStatus.progress / pipelineStatus.total) * 100) : 0}
              status={pipelineStatus.state === 'failed' ? 'exception' : pipelineStatus.state === 'done' ? 'success' : 'active'}
              size="small"
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {pipelineStatus.detail || pipelineStatus.state}
            </Text>
            {pipelineStatus.state === 'failed' && pipelineStatus.detail && (
              <Alert type="error" message={pipelineStatus.detail} style={{ marginTop: 8 }} showIcon size="small" />
            )}
            {pipelineStatus.state === 'done' && (
              <Alert type="success" message="Pipeline complete! Click 'Results' in Previous Runs below to view." style={{ marginTop: 8 }} showIcon />
            )}
          </div>
        )}

        {/* Pipeline Logs */}
        {showPipelineLogs && (
          <div style={{
            marginTop: 12, background: '#1e1e1e', color: '#d4d4d4', fontFamily: 'Consolas, monospace',
            fontSize: 12, padding: '8px 12px', borderRadius: 6, maxHeight: 250,
            overflowY: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.6,
          }} ref={el => { if (el) el.scrollTop = el.scrollHeight }}>
            {pipelineLogs.length === 0
              ? <span style={{ color: '#888' }}>No log output yet...</span>
              : pipelineLogs.map((line, i) => {
                  let color = '#d4d4d4'
                  if (line.includes('[ERROR]')) color = '#f44747'
                  else if (line.includes('[WARNING]')) color = '#cca700'
                  else if (line.includes('complete') || line.includes('Complete')) color = '#6a9955'
                  return <div key={i} style={{ color }}>{line}</div>
                })
            }
          </div>
        )}
      </Card>

      {/* Prompt Edit Modal */}
      <Modal
        title={`Edit Prompt — ${promptModal.label}`}
        open={promptModal.open}
        onCancel={() => setPromptModal({ open: false, specId: null, label: '' })}
        width={720}
        footer={[
          <Button key="reset" onClick={resetPromptToDefault} style={{ float: 'left' }}>
            Reset to Default
          </Button>,
          <Button key="cancel" onClick={() => setPromptModal({ open: false, specId: null, label: '' })}>
            Cancel
          </Button>,
          <Button key="save" type="primary" onClick={savePromptOverride}>
            Save Prompt
          </Button>,
        ]}
      >
        <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
          Edit this prompt directly. This is the single source of truth for this analysis type.
          Changes are saved per-project and won't affect the default.
          Click "Reset to Default" to revert to auto-generated instructions.
        </Paragraph>
        <Input.TextArea
          rows={12}
          value={promptText}
          onChange={e => setPromptText(e.target.value)}
          style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
        />
        {promptModal.specId && defaultPrompts[promptModal.specId] && promptText.trim() !== defaultPrompts[promptModal.specId]?.trim() && (
          <Tag color="orange" style={{ marginTop: 8 }}>Modified from default</Tag>
        )}
      </Modal>

      {/* Classic Topic Suggest Modal */}
      <Modal
        title="Suggest Topics With LLM"
        open={suggestModalOpen}
        onCancel={() => setSuggestModalOpen(false)}
        onOk={handleSuggestTopics}
        confirmLoading={suggestRunning}
        okText="Generate Topics"
      >
        <Paragraph type="secondary" style={{ fontSize: 12 }}>
          The tool will randomly sample threads, extract topics from each thread separately,
          then run a second LLM pass to merge them into a smaller final topic set.
        </Paragraph>
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Random threads to sample</Text>
            <InputNumber min={1} max={500} value={suggestSampleSize}
              onChange={v => setSuggestSampleSize(v || 30)} style={{ width: 180 }} />
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Content scope</Text>
            <Switch
              checked={suggestUseAllContent}
              onChange={setSuggestUseAllContent}
              checkedChildren="All content"
              unCheckedChildren="Main post"
            />
            <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
              {suggestUseAllContent ? 'Use post body + comments (if available)' : 'Use title + snippet only'}
            </Text>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Final topic cap</Text>
            <InputNumber min={3} max={30} value={suggestMaxTopics}
              onChange={v => setSuggestMaxTopics(v || 10)} style={{ width: 180 }} />
          </div>
        </Space>
      </Modal>

      {/* 4. Classic Analysis (TF-IDF, Topics, Summarization) */}
      <Card title="Classic Analysis (TF-IDF, Topics, Summarization)" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
          Rule-based and statistical analysis that complements the LLM pipeline above.
          These steps use TF-IDF keyword extraction, topic classification, and hierarchical summarization.
        </Paragraph>
        <Collapse size="small" style={{ marginBottom: 12 }}>
          <Panel
            key="topic-config"
            header={<Text strong>Topic Configuration ({topics.length})</Text>}
            extra={
              <Space onClick={e => e.stopPropagation()}>
                <Button size="small" icon={<RocketOutlined />} onClick={() => setSuggestModalOpen(true)}>
                  LLM Suggest
                </Button>
                <Button size="small" icon={<PlusOutlined />} type="primary" onClick={() => setShowCreate(!showCreate)}>
                  New
                </Button>
                <input ref={csvRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleCSVUpload} />
                <Dropdown menu={{ items: topicMenuItems, onClick: handleTopicMenu }} trigger={['click']}>
                  <Button size="small" icon={<MoreOutlined />} />
                </Dropdown>
              </Space>
            }
          >
            <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
              This configuration is for classic topic discovery/classification. You can maintain manual topics,
              or generate LLM topics from a sampled set of threads via "LLM Suggest".
            </Paragraph>
            {showCreate && (
              <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}>
                <Space wrap size={8}>
                  <Input size="small" placeholder="Topic name *" value={newTopic.name} onChange={e => setNewTopic(p => ({ ...p, name: e.target.value }))} style={{ width: 180 }} />
                  <Input size="small" placeholder="Group" value={newTopic.group_name} onChange={e => setNewTopic(p => ({ ...p, group_name: e.target.value }))} style={{ width: 140 }} />
                  <Input size="small" placeholder='Rules: "keyword" AND "other"' value={newTopic.rules_json} onChange={e => setNewTopic(p => ({ ...p, rules_json: e.target.value }))} style={{ width: 260 }} />
                  <Button size="small" type="primary" icon={<PlusOutlined />} onClick={handleCreateTopic}>Create</Button>
                  <Button size="small" onClick={() => setShowCreate(false)}>Cancel</Button>
                </Space>
              </Card>
            )}
            <Table dataSource={topics} columns={topicColumns} rowKey="id" size="small"
              loading={topicsLoading} pagination={{ pageSize: 10, size: 'small' }} />
          </Panel>
        </Collapse>
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Checkbox.Group value={steps} onChange={setSteps}
            options={[
              { label: 'Sentiment & Aspects', value: 'sentiment' },
              { label: 'TF-IDF Keywords', value: 'keywords' },
              { label: 'Topic Discovery + Classification', value: 'topics' },
              { label: 'Hierarchical Summarization', value: 'summarize' },
            ]}
          />
          <Space wrap>
            <Button size="small" type={showLogs ? 'primary' : 'default'} ghost={showLogs}
              icon={<EyeOutlined />} onClick={() => { setShowLogs(!showLogs); if (!showLogs) fetchLogs() }}>
              {showLogs ? 'Hide Logs' : 'View Logs'}
            </Button>
          </Space>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>
            Each run creates an independent snapshot of results. Previous runs are preserved and can be viewed separately.
          </Paragraph>
        </Space>
      </Card>

      {/* --- Combined Run Button --- */}
      <Card size="small" style={{ marginBottom: 16, background: '#f0f5ff', borderColor: '#adc6ff' }}>
        <Space wrap align="center" style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space wrap>
            <Input size="small" style={{ width: 200 }} placeholder="Run name (optional)"
              value={pipelineRunName || runName} onChange={e => { setPipelineRunName(e.target.value); setRunName(e.target.value) }} />
            <Tooltip title="Run analysis using fetched preview data instead of fully scraped posts">
              <Checkbox checked={usePreview} onChange={e => setUsePreview(e.target.checked)}>
                <span style={{ fontSize: 12 }}>Use preview data</span>
              </Checkbox>
            </Tooltip>
          </Space>
          <Space>
            <Button type="primary" size="large" icon={<RocketOutlined />}
              onClick={handleRunBoth} loading={pipelineRunning || running}
              disabled={!selectedProject || (pipelineConfig.analyses.filter(a => a.enabled).length === 0 && steps.length === 0)}>
              {pipelineRunning || running ? 'Running...' : 'Run All Analysis'}
            </Button>
            <Dropdown menu={{ items: [
              { key: 'modular', label: 'Run Modular Pipeline Only', icon: <RocketOutlined />,
                disabled: !selectedProject || pipelineConfig.analyses.filter(a => a.enabled).length === 0,
                onClick: handleRunPipeline },
              { key: 'classic', label: 'Run Classic Analysis Only', icon: <ThunderboltOutlined />,
                disabled: !selectedProject || steps.length === 0,
                onClick: handleRun },
            ]}} trigger={['click']}>
              <Button size="large" icon={<MoreOutlined />} />
            </Dropdown>
          </Space>
        </Space>
      </Card>

      {/* Progress Stepper */}
      {(running || status.state === 'done' || status.state === 'failed' || completedSteps.length > 0) && activeSteps.length > 0 && (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Steps size="small" current={currentStepIdx}
            status={status.state === 'failed' ? 'error' : undefined}>
            {activeSteps.map(s => {
              const isDone = completedSteps.includes(s)
              return <Steps.Step key={s} title={ANALYSIS_STEP_LABELS[s] || s}
                status={isDone && !running ? 'finish' : undefined} />
            })}
            <Steps.Step title="Done" />
          </Steps>
          {status.state === 'failed' && status.detail && (
            <Alert type="error" message={status.detail} style={{ marginTop: 8 }} showIcon />
          )}
          {status.state === 'done' && status.step === 'all' && (
            <Alert type="success" message="Analysis complete! Check the dashboard pages for results." style={{ marginTop: 8 }} showIcon />
          )}
        </Card>
      )}

      {/* Log Viewer */}
      {showLogs && (
        <Card size="small" title={<Text style={{ fontSize: 13 }}><EyeOutlined /> Analysis Logs</Text>}>
          <div style={{
            background: '#1e1e1e', color: '#d4d4d4', fontFamily: 'Consolas, monospace',
            fontSize: 12, padding: '8px 12px', borderRadius: 6, maxHeight: 350,
            overflowY: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.6,
          }} ref={el => { if (el) el.scrollTop = el.scrollHeight }}>
            {logLines.length === 0
              ? <span style={{ color: '#888' }}>No log output yet...</span>
              : logLines.map((line, i) => {
                  let color = '#d4d4d4'
                  if (line.includes('[ERROR]')) color = '#f44747'
                  else if (line.includes('[WARNING]')) color = '#cca700'
                  else if (line.includes('complete') || line.includes('Complete')) color = '#6a9955'
                  return <div key={i} style={{ color }}>{line}</div>
                })
            }
          </div>
        </Card>
      )}

      {/* 4. Previous Runs */}
      <Card title="Previous Analysis Runs" size="small" style={{ marginTop: 16 }}
        extra={<Button size="small" icon={<ReloadOutlined />} onClick={loadRuns}>Refresh</Button>}>
        {runs.length === 0 ? (
          <Text type="secondary">No analysis runs yet. Configure settings above and click "Run Analysis".</Text>
        ) : (
          <Table dataSource={runs} rowKey="id" size="small" pagination={{ pageSize: 10, size: 'small' }}
            columns={[
              { title: 'Run', dataIndex: 'name', width: 180, render: v => <Text strong>{v}</Text> },
              { title: 'Status', dataIndex: 'status', width: 90,
                render: v => <Badge status={RUN_STATUS_COLORS[v] || 'default'} text={v} /> },
              { title: 'Steps', dataIndex: 'steps', render: v => (
                <Space size={4} wrap>
                  {(v || []).map(s => <Tag key={s} size="small">{ANALYSIS_STEP_LABELS[s] || s}</Tag>)}
                </Space>
              )},
              { title: 'Started', dataIndex: 'started_at', width: 160,
                render: v => v ? new Date(v).toLocaleString() : '—' },
              { title: 'Completed', dataIndex: 'completed_at', width: 160,
                render: v => v ? new Date(v).toLocaleString() : '—' },
              { title: '', width: 100, align: 'right',
                render: (_, r) => (
                  <Space size={4}>
                    {r.status === 'done' && (r.steps || []).includes('pipeline') && (
                      <Button size="small" icon={<EyeOutlined />} onClick={() => loadPipelineResults(r.id)}>
                        Results
                      </Button>
                    )}
                    {r.name !== 'Legacy (pre-run)' ? (
                      <Popconfirm title="Delete this run and all its results?" onConfirm={() => deleteRun(r.id)} okButtonProps={{ danger: true }}>
                        <Button size="small" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    ) : null}
                  </Space>
                )},
            ]}
          />
        )}
      </Card>

      {/* Pipeline Results Modal */}
      <Modal
        open={resultsModalOpen}
        onCancel={() => setResultsModalOpen(false)}
        footer={null}
        width="95vw"
        style={{ top: 20 }}
        title={<Text strong>Pipeline Results — Run #{resultsRunId}</Text>}
        destroyOnClose
      >
        {pipelineResults && <PipelineResultsViewer data={pipelineResults} />}
      </Modal>
    </div>
  )
}

// =====================================================
// Tags Tab
// =====================================================
function TagsTab({ selectedProject }) {
  const [tags, setTags] = useState([])
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editTag, setEditTag] = useState(null) // tag object being edited, or null
  const [form] = Form.useForm()
  const [resultsModal, setResultsModal] = useState(null) // {tag_id, name}
  const [results, setResults] = useState({ items: [], total: 0 })
  const [resultsPage, setResultsPage] = useState(1)
  const [resultsFilter, setResultsFilter] = useState('all')
  const progressPoll = useRef(null)

  const loadTags = useCallback(async () => {
    if (!selectedProject) return
    setLoading(true)
    try {
      const res = await api.get(`/tags/${selectedProject}`)
      setTags(res.data)
    } catch { /* ignore */ }
    setLoading(false)
  }, [selectedProject])

  useEffect(() => { loadTags() }, [loadTags])
  useEffect(() => { return () => { if (progressPoll.current) clearInterval(progressPoll.current) } }, [])

  const handleCreate = async (values) => {
    try {
      let config = values.config || ''
      if (values.method === 'keyword' && config && !config.startsWith('[')) {
        // Convert comma-separated to JSON array
        config = JSON.stringify(config.split(',').map(k => k.trim()).filter(Boolean))
      }
      await api.post(`/tags/${selectedProject}`, { ...values, config })
      message.success(`Tag "${values.name}" created`)
      form.resetFields()
      setCreating(false)
      loadTags()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to create tag')
    }
  }

  const handleUpdate = async (values) => {
    if (!editTag) return
    try {
      let config = values.config || ''
      if (values.method === 'keyword' && config && !config.startsWith('[')) {
        config = JSON.stringify(config.split(',').map(k => k.trim()).filter(Boolean))
      }
      await api.put(`/tags/${selectedProject}/${editTag.id}`, { ...values, config })
      message.success('Tag updated')
      setEditTag(null)
      loadTags()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to update tag')
    }
  }

  const handleDelete = async (tagId) => {
    try {
      await api.delete(`/tags/${selectedProject}/${tagId}`)
      message.success('Tag deleted')
      loadTags()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to delete')
    }
  }

  const handleRun = async (tagId) => {
    try {
      await api.post(`/tags/${selectedProject}/${tagId}/run`)
      message.info('Tagging started...')
      // Start polling progress
      if (progressPoll.current) clearInterval(progressPoll.current)
      progressPoll.current = setInterval(async () => {
        try {
          const res = await api.get(`/tags/${selectedProject}/${tagId}/progress`)
          const p = res.data
          // Update tag in-place with progress
          setTags(prev => prev.map(t => t.id === tagId ? { ...t, _progress: p } : t))
          if (p.state === 'done' || p.state === 'failed') {
            clearInterval(progressPoll.current)
            progressPoll.current = null
            if (p.state === 'done') message.success(`Tagging complete: ${p.matched} matched of ${p.total}`)
            else message.error('Tagging failed')
            loadTags()
          }
        } catch { /* ignore */ }
      }, 1500)
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start tagging')
    }
  }

  const loadResults = async (tagId, tagName, page = 1, filter = 'all') => {
    try {
      const res = await api.get(`/tags/${selectedProject}/${tagId}/results`, {
        params: { page, page_size: 50, filter }
      })
      setResults(res.data)
      setResultsPage(page)
      setResultsFilter(filter)
      setResultsModal({ tag_id: tagId, name: tagName })
    } catch (err) {
      message.error('Failed to load results')
    }
  }

  if (!selectedProject) return <Alert message="Select a project first" type="info" showIcon />

  return (
    <div>
      <Card size="small" style={{ marginBottom: 16 }}
        title="Thread Tags"
        extra={
          <Button type="primary" size="small" icon={<PlusOutlined />}
            onClick={() => { setCreating(true); form.resetFields() }}>
            New Tag
          </Button>
        }
      >
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
          Define named tags to classify threads. Tags can use LLM prompts or keyword matching.
          A thread can have multiple tags. Use tags to filter which threads get analyzed.
        </Paragraph>

        {/* Tag list */}
        {loading ? <Text type="secondary">Loading...</Text> : (
          <Table dataSource={tags} rowKey="id" size="small" pagination={false}
            columns={[
              { title: 'Name', dataIndex: 'name', width: 150,
                render: v => <Text strong>{v}</Text> },
              { title: 'Method', dataIndex: 'method', width: 90,
                render: v => <Tag color={v === 'llm' ? 'blue' : 'green'}>{v.toUpperCase()}</Tag> },
              { title: 'Model', dataIndex: 'model', width: 130,
                render: (v, r) => r.method === 'llm' ? <Text style={{ fontSize: 11 }}>{v}</Text> : '—' },
              { title: 'Tagged', dataIndex: 'total_tagged', width: 80, align: 'center' },
              { title: 'Matched', dataIndex: 'total_matched', width: 80, align: 'center',
                render: (v, r) => r.total_tagged > 0
                  ? <Text strong style={{ color: '#52c41a' }}>{v} <Text type="secondary" style={{ fontSize: 11 }}>({Math.round(v / r.total_tagged * 100)}%)</Text></Text>
                  : '—'
              },
              { title: 'Progress', width: 150, render: (_, r) => {
                const p = r._progress
                if (!p || p.state === 'idle' || p.state === 'done') return null
                if (p.state === 'running') return (
                  <Progress size="small" percent={Math.round(p.done / Math.max(p.total, 1) * 100)}
                    format={() => `${p.done}/${p.total}`} />
                )
                if (p.state === 'failed') return <Tag color="red">Failed</Tag>
                return null
              }},
              { title: '', width: 200, align: 'right', render: (_, r) => (
                <Space size={4}>
                  <Button size="small" onClick={() => handleRun(r.id)} icon={<PlayCircleOutlined />}
                    loading={r._progress?.state === 'running'}>
                    {r.total_tagged > 0 ? 'Re-run' : 'Run'}
                  </Button>
                  {r.total_tagged > 0 && (
                    <Button size="small" icon={<EyeOutlined />}
                      onClick={() => loadResults(r.id, r.name)}>
                      Results
                    </Button>
                  )}
                  <Button size="small" icon={<EditOutlined />}
                    onClick={() => setEditTag(r)} />
                  <Popconfirm title="Delete this tag and all its results?" onConfirm={() => handleDelete(r.id)}
                    okButtonProps={{ danger: true }}>
                    <Button size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Space>
              )},
            ]}
          />
        )}
      </Card>

      {/* Create / Edit drawer */}
      <Drawer
        title={editTag ? `Edit Tag: ${editTag.name}` : 'New Tag'}
        open={creating || !!editTag}
        onClose={() => { setCreating(false); setEditTag(null) }}
        width={480}
        extra={
          <Button type="primary" onClick={() => form.submit()}>
            {editTag ? 'Update' : 'Create'}
          </Button>
        }
      >
        <Form form={form} layout="vertical"
          initialValues={editTag || { method: 'llm', model: 'gpt-4.1-nano' }}
          onFinish={editTag ? handleUpdate : handleCreate}
          key={editTag?.id || 'new'}
        >
          <Form.Item name="name" label="Tag Name" rules={[{ required: true }]}>
            <Input placeholder="e.g. mentions_wells_fargo, mobile_banking, competitor_comparison" />
          </Form.Item>
          <Form.Item name="method" label="Method">
            <Select options={[
              { value: 'llm', label: 'LLM Classification' },
              { value: 'keyword', label: 'Keyword Matching' },
            ]} />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.method !== cur.method}>
            {({ getFieldValue }) => getFieldValue('method') === 'llm' ? (
              <>
                <Form.Item name="config" label="Prompt"
                  tooltip="Describe what this tag should match. The LLM will see each thread's title, body, and subreddit."
                  rules={[{ required: true }]}>
                  <Input.TextArea rows={6} placeholder={
                    'Determine if this Reddit thread discusses or mentions Wells Fargo banking services, products, or customer experiences.\n\nMatch if the thread contains discussion about Wells Fargo in any context — complaints, praise, comparisons, questions, etc.'
                  } style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} />
                </Form.Item>
                <Form.Item name="model" label="Model">
                  <Select options={MODEL_OPTIONS} />
                </Form.Item>
              </>
            ) : (
              <Form.Item name="config" label="Keywords"
                tooltip="Comma-separated keywords or phrases. A thread matches if any keyword appears in its title or snippet."
                rules={[{ required: true }]}>
                <Input.TextArea rows={4} placeholder="wells fargo, WF, wellsfargo, well's fargo"
                  style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} />
              </Form.Item>
            )}
          </Form.Item>
        </Form>
      </Drawer>

      {/* Results modal */}
      <Modal
        open={!!resultsModal}
        onCancel={() => setResultsModal(null)}
        footer={null}
        width="80vw"
        style={{ top: 20 }}
        title={<Text strong>Tag Results: {resultsModal?.name}</Text>}
        destroyOnClose
      >
        <Space style={{ marginBottom: 12 }}>
          <Select size="small" value={resultsFilter} onChange={f => loadResults(resultsModal.tag_id, resultsModal.name, 1, f)}
            options={[
              { value: 'all', label: 'All threads' },
              { value: 'matched', label: 'Matched only' },
              { value: 'unmatched', label: 'Unmatched only' },
            ]} style={{ width: 150 }} />
          <Text type="secondary" style={{ fontSize: 12 }}>{results.total} threads</Text>
        </Space>
        <Table dataSource={results.items} rowKey="raw_post_id" size="small"
          pagination={{
            current: resultsPage, pageSize: 50, total: results.total,
            onChange: p => loadResults(resultsModal.tag_id, resultsModal.name, p, resultsFilter),
            size: 'small',
          }}
          columns={[
            { title: 'Thread', dataIndex: 'title', ellipsis: true,
              render: (v, r) => <a href={r.source_url} target="_blank" rel="noopener noreferrer">{v || r.source_url}</a> },
            { title: 'Subreddit', dataIndex: 'subreddit', width: 140 },
            { title: 'Match', dataIndex: 'matched', width: 80, align: 'center',
              render: v => v ? <Tag color="green">Yes</Tag> : <Tag>No</Tag> },
            { title: 'Score', dataIndex: 'score', width: 70, align: 'center',
              render: v => <Text style={{ fontSize: 12 }}>{v}</Text> },
            { title: 'Reason', dataIndex: 'reason', ellipsis: true,
              render: v => <Text type="secondary" style={{ fontSize: 11 }}>{v}</Text> },
          ]}
        />
      </Modal>
    </div>
  )
}

// =====================================================
// Meta-Analysis Tab
// =====================================================
function MetaAnalysisConfigTab({ selectedProject }) {
  const [runs, setRuns] = useState([])
  const [selectedRunId, setSelectedRunId] = useState(null)
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryResult, setSummaryResult] = useState(null)
  const [compLoading, setCompLoading] = useState(false)
  const [compResult, setCompResult] = useState(null)
  const [dateLoading, setDateLoading] = useState(false)
  const [dateResult, setDateResult] = useState(null)

  // Tag consolidation — 3-step flow
  const [freqLoading, setFreqLoading] = useState(false)
  const [freqResult, setFreqResult] = useState(null)
  const [consolidateLoading, setConsolidateLoading] = useState(false)
  const [consolidateResult, setConsolidateResult] = useState(null)
  const [targetCategories, setTargetCategories] = useState(15)
  const [applyLoading, setApplyLoading] = useState(false)
  const [applyResult, setApplyResult] = useState(null)

  useEffect(() => {
    if (!selectedProject) return
    api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
      .then(r => {
        const list = (Array.isArray(r.data) ? r.data : []).filter(x => x.status === 'done')
        setRuns(list)
        if (list.length > 0 && !selectedRunId) setSelectedRunId(list[list.length - 1].id)
      }).catch(() => setRuns([]))
  }, [selectedProject])

  const runAction = async (url, setLoading, setResult) => {
    if (!selectedRunId) { message.warning('Select a run first'); return }
    setLoading(true)
    try {
      const r = await api.post(url, { project_id: selectedProject, run_id: selectedRunId })
      setResult(r.data)
      message.success('Done')
    } catch { message.error('Failed') }
    finally { setLoading(false) }
  }

  if (!selectedProject) return <Alert type="info" message="Select a project first." />

  return (
    <div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }}
        message="Run LLM-powered meta-analysis across all pipeline results for a completed run. Results are saved as v2 versions — originals are never overwritten." />

      <Space style={{ marginBottom: 16 }}>
        <Text type="secondary">Analysis Run:</Text>
        <Select style={{ width: 280 }} value={selectedRunId} onChange={v => { setSelectedRunId(v); setSummaryResult(null); setCompResult(null); setDateResult(null); setFreqResult(null); setConsolidateResult(null); setApplyResult(null) }}
          placeholder="Select a completed run"
          options={runs.map(r => ({ value: r.id, label: `${r.name} (run #${r.id})` }))} />
        <Button size="small" icon={<ReloadOutlined />} onClick={() => {
          api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
            .then(r => setRuns((Array.isArray(r.data) ? r.data : []).filter(x => x.status === 'done')))
            .catch(() => {})
        }}>Refresh</Button>
      </Space>

      <div style={{ display: 'flex', gap: 16 }}>
        {/* Cross-Thread Summarization */}
        <Card size="small" title="Cross-Thread Summarization" style={{ flex: 1 }}
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={summaryLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/summarize', setSummaryLoading, setSummaryResult)}>Generate</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Summarize sentiment, entity, dimension, and topic findings across all threads in this run.
          </Paragraph>
          {summaryResult && (
            <div style={{ marginTop: 8 }}>
              {Object.entries(summaryResult.summaries || {}).map(([key, text]) => (
                <div key={key} style={{ marginBottom: 8 }}>
                  <Text strong>{key}</Text>
                  <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{text}</Paragraph>
                </div>
              ))}
              {summaryResult.saved_as && <Tag color="green">Saved: {summaryResult.saved_as}</Tag>}
            </div>
          )}
        </Card>

        {/* Comparison Context */}
        <Card size="small" title="Comparison Context" style={{ flex: 1 }}
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={compLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/comparison-context', setCompLoading, setCompResult)}>Generate</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            For each pairwise comparison winner, summarize why across threads.
          </Paragraph>
          {compResult && (
            <div style={{ marginTop: 8 }}>
              {(compResult.comparisons || []).map((c, i) => (
                <Card key={i} size="small" style={{ marginBottom: 8, background: '#fafafa' }}>
                  <Text strong>{c.entity_a} vs {c.entity_b}</Text>
                  {c.dimension && <Tag style={{ marginLeft: 8 }}>{c.dimension}</Tag>}
                  <div style={{ marginTop: 4 }}><Text type="secondary">Winner: </Text><Text strong>{c.winner}</Text></div>
                  <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{c.context}</Paragraph>
                </Card>
              ))}
              {compResult.saved_as && <Tag color="green">Saved: {compResult.saved_as}</Tag>}
            </div>
          )}
        </Card>

        {/* Tag Consolidation (3-step) */}
        <Card size="small" title="Tag Consolidation" style={{ flex: 1 }}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            3-step flow: (1) Build frequency table, (2) LLM suggests consolidated categories, (3) Apply mappings. Originals are preserved; a <code>consolidated_tag</code> key is added alongside.
          </Paragraph>

          {/* Step 1: Frequency Table */}
          <div style={{ marginTop: 8 }}>
            <Button size="small" icon={<ThunderboltOutlined />} loading={freqLoading} disabled={!selectedRunId}
              onClick={async () => {
                setFreqLoading(true); setConsolidateResult(null); setApplyResult(null)
                try {
                  const r = await api.post('/jobs/meta-analysis/tag-frequency', { project_id: selectedProject, run_id: selectedRunId })
                  setFreqResult(r.data); message.success(`${r.data.total_unique} unique tags found`)
                } catch { message.error('Failed to get frequencies') }
                setFreqLoading(false)
              }}>Step 1: Get Tag Frequencies</Button>
          </div>

          {freqResult && (
            <div style={{ marginTop: 8 }}>
              <Text type="secondary" style={{ fontSize: 11 }}>{freqResult.total_unique} unique tags, {freqResult.total_mentions} total mentions</Text>
              <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 4, fontSize: 12, lineHeight: '20px' }}>
                {(freqResult.frequency || []).map((f, i) => (
                  <div key={i}><Tag style={{ fontSize: 11 }}>{f.tag}</Tag> <Text type="secondary">{f.count}</Text></div>
                ))}
              </div>

              {/* Step 2: LLM Consolidation */}
              <Divider style={{ margin: '8px 0' }} />
              <Space>
                <Text type="secondary" style={{ fontSize: 11 }}>Target categories:</Text>
                <InputNumber size="small" min={3} max={50} value={targetCategories} onChange={v => setTargetCategories(v ?? 15)} style={{ width: 65 }} />
                <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={consolidateLoading}
                  onClick={async () => {
                    setConsolidateLoading(true); setApplyResult(null)
                    try {
                      const r = await api.post('/jobs/meta-analysis/tag-consolidate', {
                        project_id: selectedProject, run_id: selectedRunId,
                        frequency: freqResult.frequency, target_categories: targetCategories,
                      })
                      setConsolidateResult(r.data); message.success(`${r.data.new_category_count} categories suggested`)
                    } catch { message.error('LLM consolidation failed') }
                    setConsolidateLoading(false)
                  }}>Step 2: Consolidate</Button>
              </Space>
            </div>
          )}

          {consolidateResult && (
            <div style={{ marginTop: 8 }}>
              <Text strong style={{ fontSize: 12 }}>Categories ({consolidateResult.new_category_count}):</Text>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                {(consolidateResult.categories || []).map((c, i) => (
                  <Tag key={i} color="blue" title={c.description}>{c.name}</Tag>
                ))}
              </div>
              <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 8, fontSize: 12, lineHeight: '20px' }}>
                {(consolidateResult.mappings || []).map((m, i) => (
                  <div key={i}><Tag style={{ fontSize: 11 }}>{m.original}</Tag> → <Tag color="blue" style={{ fontSize: 11 }}>{m.new_category}</Tag></div>
                ))}
              </div>
              {consolidateResult.saved_as && <div style={{ marginTop: 4 }}><Tag color="green" style={{ fontSize: 10 }}>Saved: {consolidateResult.saved_as}</Tag></div>}

              {/* Step 3: Apply */}
              <Divider style={{ margin: '8px 0' }} />
              <Button size="small" type="primary" danger icon={<ThunderboltOutlined />} loading={applyLoading}
                onClick={async () => {
                  setApplyLoading(true)
                  try {
                    const r = await api.post('/jobs/meta-analysis/tag-apply', {
                      project_id: selectedProject, run_id: selectedRunId,
                      mappings: consolidateResult.mappings,
                    })
                    setApplyResult(r.data); message.success(`Applied to ${r.data.rows_updated} rows`)
                  } catch { message.error('Apply failed') }
                  setApplyLoading(false)
                }}>Step 3: Apply Mappings</Button>

              {applyResult && (
                <div style={{ marginTop: 8 }}>
                  <Tag color="green">{applyResult.rows_updated} rows updated</Tag>
                  <Tag>{applyResult.mappings_applied} mappings applied</Tag>
                  <Tag>{applyResult.total_rows} total rows checked</Tag>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* Backfill Dates — separate row */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Backfill Thread Dates"
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={dateLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/backfill-dates', setDateLoading, setDateResult)}>Patch Dates</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Retroactively match thread URLs against staging data, thread_dates.json, and RawPost records to fill in missing <code>source_created_date</code> on analysis results.
            No LLM calls — pure data matching. This enables time-series charts for older runs that were missing date data.
          </Paragraph>
          {dateResult && (
            <div style={{ marginTop: 8 }}>
              <Text>{dateResult.message}</Text>
              <div style={{ marginTop: 8 }}>
                <Tag color="green">{dateResult.patched} patched</Tag>
                <Tag color="blue">{dateResult.already_had} already had dates</Tag>
                {dateResult.still_missing > 0 && <Tag color="orange">{dateResult.still_missing} still missing</Tag>}
                <Tag>{dateResult.date_sources_found} date sources found</Tag>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}

// =====================================================
// Data Upload Tab
// =====================================================
function DataUploadTab({ selectedProject, loadJobs }) {
  const [uploadLoading, setUploadLoading] = useState(false)
  const [result, setResult] = useState(null)
  const fileRef = useRef(null)

  const handleUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    if (!selectedProject) { message.warning('Select a project first'); return }

    setUploadLoading(true)
    setResult(null)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const res = await api.post(`/upload/upload?project_id=${selectedProject}`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      setResult(res.data)
      message.success(`Imported ${res.data.imported} posts (${res.data.skipped} skipped)`)
      if (loadJobs) loadJobs()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Upload failed')
    }
    setUploadLoading(false)
  }

  return (
    <div>
      {!selectedProject && (
        <Alert message="Select a project in the Projects tab first" type="warning" showIcon style={{ marginBottom: 16 }} />
      )}

      <Card title="Upload Data (CSV / JSONL)" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Upload externally collected data directly. Supports CSV and JSONL formats.
          Posts are de-duplicated by source URL.
        </Paragraph>

        <Space direction="vertical" size={12}>
          <Button type="primary" icon={<UploadOutlined />} loading={uploadLoading}
            onClick={() => fileRef.current?.click()} disabled={!selectedProject}>
            Upload File
          </Button>
          <input ref={fileRef} type="file" accept=".csv,.jsonl,.json" style={{ display: 'none' }} onChange={handleUpload} />

          {result && (
            <Alert type="success" showIcon
              message={`Imported ${result.imported} posts, skipped ${result.skipped} duplicates`}
              description={`Job ID: ${result.job_id}`}
            />
          )}

          <Card size="small" style={{ background: '#fafafa' }}>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>CSV Format</Text>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
              Required columns: <Tag>title</Tag> and/or <Tag>source_url</Tag><br/>
              Optional: <Tag>snippet</Tag> <Tag>body</Tag> <Tag>author</Tag> <Tag>subreddit</Tag> <Tag>score</Tag> <Tag>num_comments</Tag> <Tag>source_created_date</Tag> <Tag>market</Tag> <Tag>source_type</Tag>
            </Paragraph>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>JSONL Format</Text>
            <Paragraph type="secondary" style={{ fontSize: 12 }}>
              One JSON object per line with the same fields as CSV.
            </Paragraph>
          </Card>
        </Space>
      </Card>
    </div>
  )
}

// =====================================================
// Main Config Page
// =====================================================
export default function Config() {
  const { projectId: contextProjectId, setProjectId: setContextProjectId, refreshRuns: refreshHeaderRuns } = useOutletContext()
  const [projects, setProjects] = useState([])
  const [jobs, setJobs] = useState([])
  const [selectedProject, setSelectedProjectLocal] = useState(() => {
    // Initialize from context (header selector) if available, else localStorage
    if (contextProjectId) return contextProjectId
    const saved = localStorage.getItem('selectedProjectId')
    return saved ? Number(saved) : null
  })
  const [activeTab, setActiveTab] = useState(() => sessionStorage.getItem('config_activeTab') || 'projects')
  const pollRef = useRef(null)

  // Bidirectional sync: when header project changes, update Config
  useEffect(() => {
    if (contextProjectId && contextProjectId !== selectedProject) {
      setSelectedProjectLocal(contextProjectId)
    }
  }, [contextProjectId])

  // Wrap setter to sync both local + header
  const setSelectedProject = useCallback((id) => {
    setSelectedProjectLocal(id)
    if (id != null) localStorage.setItem('selectedProjectId', String(id))
    if (setContextProjectId) setContextProjectId(id)
  }, [setContextProjectId])

  // Persist tab selection across refreshes
  useEffect(() => { sessionStorage.setItem('config_activeTab', activeTab) }, [activeTab])

  const loadProjects = () => {
    api.get('/projects/').then(res => {
      setProjects(res.data)
      if (res.data.length > 0 && !selectedProject) setSelectedProject(res.data[0].id)
    }).catch(() => {})
  }

  const loadJobs = useCallback(() => {
    const params = selectedProject ? { project_id: selectedProject } : {}
    api.get('/jobs/', { params }).then(res => setJobs(res.data)).catch(() => {})
  }, [selectedProject])

  useEffect(() => { loadProjects() }, [])
  useEffect(() => { if (selectedProject) loadJobs() }, [selectedProject, loadJobs])

  // Poll jobs that are in-progress
  useEffect(() => {
    const hasActive = jobs.some(j =>
      ['pending', 'discovering', 'previewing', 'filtering', 'scraping', 'running'].includes(j.status)
    )
    if (hasActive) {
      pollRef.current = setInterval(loadJobs, 3000)
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current) }
  }, [jobs, loadJobs])

  const projectLabel = projects.find(p => p.id === selectedProject)?.name || 'None'

  const tabItems = [
    {
      key: 'projects',
      label: 'Projects',
      children: (
        <ProjectsTab
          projects={projects} loadProjects={loadProjects}
          selectedProject={selectedProject} setSelectedProject={setSelectedProject}
        />
      ),
    },
    {
      key: 'sources',
      label: 'Data Sources',
      children: <DataSourcesTab selectedProject={selectedProject} loadJobs={loadJobs} />,
    },
    {
      key: 'pipeline',
      label: `Pipeline (${jobs.length})`,
      children: <PipelineTab jobs={jobs} loadJobs={loadJobs} selectedProject={selectedProject} projects={projects} />,
    },
    {
      key: 'tags',
      label: 'Tags',
      children: <TagsTab selectedProject={selectedProject} />,
    },
    {
      key: 'analysis',
      label: 'Analysis',
      children: <AnalysisTab selectedProject={selectedProject} projects={projects} loadProjects={loadProjects} />,
    },
    {
      key: 'meta',
      label: 'Meta-Analysis',
      children: <MetaAnalysisConfigTab selectedProject={selectedProject} />,
    },
    {
      key: 'upload',
      label: 'Upload Data',
      children: <DataUploadTab selectedProject={selectedProject} loadJobs={loadJobs} />,
    },
  ]

  return (
    <div>
      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>Configuration</span>
        <Space>
          <Text type="secondary">Active Project:</Text>
          <Select
            placeholder="Select Project" style={{ width: 200 }}
            value={selectedProject} onChange={setSelectedProject}
            options={projects.map(p => ({ value: p.id, label: p.name }))}
          />
        </Space>
      </div>

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={tabItems}
        type="card"
      />
    </div>
  )
}
