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

          <Form.Item name="aspect_categories" label="Aspects of Interest (comma-separated)">
            <Input placeholder="e.g. customer_service, pricing, product_quality" />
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

          <Form.Item name="aspect_categories" label="Aspects of Interest (comma-separated)">
            <Input />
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
  const [maxComments, setMaxComments] = useState(10)
  const [relevanceThreshold, setRelevanceThreshold] = useState(0.5)
  const [minScore, setMinScore] = useState(0)
  const [minComments, setMinComments] = useState(0)
  const [maxWorkers, setMaxWorkers] = useState(4)
  const [rateLimit, setRateLimit] = useState(1.5)
  const [loading, setLoading] = useState(false)
  const fileInputRef = useRef(null)

  const applyConfig = (cfg) => {
    setSubreddits(cfg?.subreddits?.length ? cfg.subreddits : [''])
    setSearchQueries(cfg?.search_queries?.length ? cfg.search_queries : [''])
    setSort(cfg?.sort || 'new')
    setMaxPages(cfg?.max_pages || 3)
    setTimeFilter(cfg?.time_filter || 'all')
    setMaxComments(cfg?.max_comments ?? 10)
    setRelevanceThreshold(cfg?.relevance_threshold ?? 0.5)
    setMinScore(cfg?.min_score ?? 0)
    setMinComments(cfg?.min_comments ?? 0)
    setMaxWorkers(cfg?.max_workers ?? 4)
    setRateLimit(cfg?.rate_limit ?? 1.5)
  }

  const addSubreddit = () => setSubreddits([...subreddits, ''])
  const removeSubreddit = (idx) => setSubreddits(subreddits.filter((_, i) => i !== idx))
  const updateSubreddit = (idx, val) => { const copy = [...subreddits]; copy[idx] = val; setSubreddits(copy) }

  const addSearchQuery = () => setSearchQueries([...searchQueries, ''])
  const removeSearchQuery = (idx) => setSearchQueries(searchQueries.filter((_, i) => i !== idx))
  const updateSearchQuery = (idx, val) => { const copy = [...searchQueries]; copy[idx] = val; setSearchQueries(copy) }

  const buildConfig = () => ({
    subreddits: subreddits.map(s => s.trim()).filter(Boolean),
    search_queries: searchQueries.map(s => s.trim()).filter(Boolean),
    max_pages: maxPages,
    sort,
    time_filter: timeFilter,
    max_comments: maxComments,
    relevance_threshold: relevanceThreshold,
    min_score: minScore,
    min_comments: minComments,
    max_workers: maxWorkers,
    rate_limit: rateLimit,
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

      <Card title="Reddit Subreddits" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Specify one or more subreddits to discover threads from. The scraper will pull listing pages from each.
        </Paragraph>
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
      </Card>

      <Card title="Search Queries" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Optionally add Reddit-wide search queries to find relevant discussions across all subreddits.
        </Paragraph>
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
      </Card>

      <Card title="Scrape Settings" size="small" style={{ marginBottom: 16 }}>
        <Space wrap size={16}>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Sort Order</Text>
            <Select value={sort} onChange={v => setSort(v)} style={{ width: 120 }}
              options={[
                { value: 'new', label: 'New' }, { value: 'hot', label: 'Hot' },
                { value: 'top', label: 'Top' }, { value: 'rising', label: 'Rising' },
              ]} />
          </div>
          {sort === 'top' && (
            <div>
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Time Filter</Text>
              <Select value={timeFilter} onChange={v => setTimeFilter(v)} style={{ width: 120 }}
                options={[
                  { value: 'hour', label: 'Past Hour' }, { value: 'day', label: 'Past 24h' },
                  { value: 'week', label: 'Past Week' }, { value: 'month', label: 'Past Month' },
                  { value: 'year', label: 'Past Year' }, { value: 'all', label: 'All Time' },
                ]} />
            </div>
          )}
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Pages per Source</Text>
            <InputNumber min={1} max={20} value={maxPages} onChange={v => setMaxPages(v)} style={{ width: 100 }} />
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
  const [forkTopics, setForkTopics] = useState({})  // jobId -> string[]
  const [forkInput, setForkInput] = useState({})  // jobId -> string
  const [showFork, setShowFork] = useState({})  // jobId -> bool
  const [showExplorer, setShowExplorer] = useState({})  // jobId -> bool
  const [explorerData, setExplorerData] = useState({})  // jobId -> { items, total, page, per_page }
  const [explorerLoading, setExplorerLoading] = useState({})
  const [explorerFilter, setExplorerFilter] = useState({})  // jobId -> { status, q }
  const [explorerExpanded, setExplorerExpanded] = useState({})  // jobId -> Set(url)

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

  const renderPhaseSteps = (job) => {
    const currentIdx = phaseIndex(job.phase)
    const isFailed = job.status === 'failed'
    return (
      <Steps
        size="small" current={currentIdx}
        status={isFailed ? 'error' : (job.status === 'done' ? 'finish' : 'process')}
        items={PHASE_STEPS.map((step, i) => ({
          title: step.charAt(0).toUpperCase() + step.slice(1),
        }))}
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

    if (s === 'discovered') {
      buttons.push(
        <Button key="preview" size="small" icon={<EyeOutlined />} onClick={() => handleAction(job.id, 'preview')}>
          Fetch Content
        </Button>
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
                    {cfg.max_pages && <Tag color="default" size="small">{cfg.max_pages} pages</Tag>}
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

              <div style={{ marginBottom: 12 }}>
                <Space split={<Divider type="vertical" />}>
                  <Text>Discovered: <Text strong>{job.total_discovered}</Text></Text>
                  <Text>Fetched: <Text strong>{job.total_fetched || 0}</Text>{job.total_discovered > 0 && <Text type="secondary"> / {job.total_discovered}</Text>}</Text>
                  <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                  <Text>Scraped: <Text strong>{job.total_scraped}</Text></Text>
                </Space>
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

  // Whether to include LLM topic discovery in the "topics" step
  const [useLLMTopics, setUseLLMTopics] = useState(true)

  const project = projects?.find(p => p.id === selectedProject)

  // Sync guidance from project
  useEffect(() => {
    if (project) {
      setGuidance(project.analysis_guidance || '')
      setGuidanceDirty(false)
    }
  }, [project?.id, project?.analysis_guidance])

  useEffect(() => {
    if (selectedProject) { fetchStatus(); loadRuns(); loadTopics() }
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
      const res = await api.post('/jobs/analyze', { project_id: selectedProject, steps, run_name: runName || '', use_llm_topics: useLLMTopics })
      message.success(`Analysis started: ${res.data.run_name}`)
      setRunName('')
    } catch { message.error('Failed to start analysis'); setRunning(false) }
  }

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

      {/* 1. Guidance */}
      <Card title="Analysis Guidance" size="small" style={{ marginBottom: 16 }}
        extra={guidanceDirty && <Button size="small" type="primary" onClick={saveGuidance}>Save</Button>}
      >
        <Paragraph type="secondary" style={{ marginBottom: 8 }}>
          Provide instructions to guide the LLM during analysis. This text is injected into every prompt along with
          your project's company name, competitors, and aspect categories.
        </Paragraph>
        <Input.TextArea rows={4}
          placeholder="e.g. Focus on customer complaints about fees, compare against competitor pricing, flag any mentions of regulatory issues..."
          value={guidance}
          onChange={e => { setGuidance(e.target.value); setGuidanceDirty(true) }}
        />
        {project && (
          <div style={{ marginTop: 8, fontSize: 12 }}>
            <Text type="secondary">Context sent to LLM: </Text>
            <Tag size="small">{project.target_company || 'No company'}</Tag>
            {project.competitors?.length > 0 && (<>vs {project.competitors.map(c => <Tag key={c} size="small">{c}</Tag>)}</>)}
            {project.aspect_categories?.length > 0 && (<> | Aspects: {project.aspect_categories.map(a => <Tag key={a} size="small" color="blue">{a}</Tag>)}</>)}
          </div>
        )}
      </Card>

      {/* 2. Topic Configuration */}
      <Card size="small" style={{ marginBottom: 16 }}
        title={`Topic Configuration (${topics.length})`}
        extra={
          <Space>
            <Checkbox checked={useLLMTopics} onChange={e => setUseLLMTopics(e.target.checked)}>
              <span style={{ fontSize: 12 }}>Use LLM to suggest</span>
            </Checkbox>
            <Button size="small" icon={<PlusOutlined />} type="primary" onClick={() => setShowCreate(!showCreate)}>New</Button>
            <input ref={csvRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleCSVUpload} />
            <Dropdown menu={{ items: topicMenuItems, onClick: handleTopicMenu }} trigger={['click']}>
              <Button size="small" icon={<MoreOutlined />} />
            </Dropdown>
          </Space>
        }
      >
        <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
          Define manual topic rules for rule-based matching. Enable "Use LLM to suggest" to auto-discover topics during analysis.
          Topics defined here are snapshotted when you run analysis.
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
      </Card>

      {/* 3. Run Pipeline */}
      <Card title="Run Analysis Pipeline" size="small" style={{ marginBottom: 16 }}>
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
            <Input size="small" style={{ width: 200 }} placeholder="Run name (optional)"
              value={runName} onChange={e => setRunName(e.target.value)} />
            <Button type="primary" icon={<ThunderboltOutlined />}
              onClick={handleRun} loading={running}
              disabled={!selectedProject || steps.length === 0}>
              {running ? 'Running...' : 'Run Analysis'}
            </Button>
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
              { title: '', width: 60, align: 'right',
                render: (_, r) => r.name !== 'Legacy (pre-run)' ? (
                  <Popconfirm title="Delete this run and all its results?" onConfirm={() => deleteRun(r.id)} okButtonProps={{ danger: true }}>
                    <Button size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                ) : null },
            ]}
          />
        )}
      </Card>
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
    // Initialize from context (header selector) if available, else sessionStorage
    if (contextProjectId) return contextProjectId
    const saved = sessionStorage.getItem('config_selectedProject')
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
    if (setContextProjectId) setContextProjectId(id)
  }, [setContextProjectId])

  // Persist tab and project selection across refreshes
  useEffect(() => { sessionStorage.setItem('config_activeTab', activeTab) }, [activeTab])
  useEffect(() => {
    if (selectedProject != null) sessionStorage.setItem('config_selectedProject', String(selectedProject))
  }, [selectedProject])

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
      key: 'analysis',
      label: 'Analysis',
      children: <AnalysisTab selectedProject={selectedProject} projects={projects} loadProjects={loadProjects} />,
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
