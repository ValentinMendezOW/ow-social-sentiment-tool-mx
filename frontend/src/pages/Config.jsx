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
  PauseCircleOutlined, MoreOutlined, ExportOutlined, ClearOutlined,
  ToolOutlined
} from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'

const { Text, Paragraph } = Typography
const { Panel } = Collapse

const STATUS_COLORS = {
  pending: 'default', discovering: 'processing', discovered: 'cyan',
  fetching: 'processing', fetched: 'blue',
  filtering: 'processing', filtered: 'geekblue',
  scraping: 'processing', scraped: 'purple',
  combining: 'processing',
  running: 'processing', done: 'success', failed: 'error',
}
const STATUS_LABELS = {
  fetching: 'fetching', fetched: 'fetched',
  scraped: 'scraped', combining: 'combining',
}

const PHASE_STEPS = ['discover', 'fetch', 'filter', 'scrape', 'combine']
const PHASE_TO_BACKEND = { discover: 'discover', fetch: 'fetch', filter: 'filter', scrape: 'scrape', combine: 'combine' }
const BACKEND_PHASE_TO_UI = { discover: 'discover', fetch: 'fetch', filter: 'filter', scrape: 'scrape', combine: 'combine', done: 'combine' }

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
    discovered: { type: 'success', msg: 'Discovery complete! Click "Fetch" to download the full post body and top comments for each thread, or "Auto" to run all remaining steps automatically.' },
    fetching: { type: 'info', msg: 'Fetching full post body and top comments for each discovered thread. Check progress below.' },
    fetched: { type: 'success', msg: 'Fetch complete. Configure filter settings below (mode, keywords, threshold), then click "Run Filter".' },
    filtering: { type: 'info', msg: 'Filtering threads for relevance. This may take a few minutes for large batches.' },
    filtered: { type: 'success', msg: 'Filtering done! Click "Review & Adjust" to tweak the threshold, or "Scrape Comments" for incomplete threads, or "Combine" to go straight to DB.' },
    scraping: { type: 'info', msg: 'Fetching additional comments for threads that were not fully downloaded. Please wait...' },
    scraped: { type: 'success', msg: 'All comments gathered. Click "Combine to DB" to merge everything into the database for analysis.' },
    combining: { type: 'info', msg: 'Combining data and writing to the database. Please wait...' },
    running: { type: 'info', msg: 'Running full pipeline automatically. Watch progress in the logs below.' },
    done: { type: 'success', msg: 'All done! Head to the Analysis tab to run sentiment, keyword, and topic analysis on the scraped data.' },
    failed: { type: 'error', msg: 'This step failed. Check the logs for details, then Resume or Reset to try again.' },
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

  // Filter run management
  const [filterRuns, setFilterRuns] = useState({})  // jobId -> { runs: [...] }

  const loadFilterRuns = async (jobId) => {
    try {
      const res = await api.get(`/jobs/${jobId}/filter-runs`)
      setFilterRuns(prev => ({ ...prev, [jobId]: res.data }))
    } catch { /* silent */ }
  }

  const handleFilterRun = async (jobId, fresh) => {
    try {
      await api.post(`/jobs/${jobId}/filter`, { fresh })
      message.success(fresh ? 'Fresh filter started (old index archived)' : 'Filter started')
      setTimeout(loadJobs, 1000)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  const handleSelectFilterRun = async (jobId, runId) => {
    try {
      const res = await api.post(`/jobs/${jobId}/filter-select/${runId}`)
      message.success(res.data.detail)
      setTimeout(loadJobs, 500)
      loadFilterRuns(jobId)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  // Skip filter — mark all fetched as relevant
  const handleSkipFilter = async (jobId) => {
    try {
      const res = await api.post(`/jobs/${jobId}/skip-filter`)
      message.success(res.data.detail)
      setTimeout(loadJobs, 500)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  // Pipeline tally snapshot
  const [pipelineTally, setPipelineTally] = useState({})  // jobId -> tally data
  const [tallyLoading, setTallyLoading] = useState({})

  const loadPipelineTally = async (jobId) => {
    setTallyLoading(prev => ({ ...prev, [jobId]: true }))
    try {
      const res = await api.get(`/jobs/${jobId}/pipeline-tally`)
      setPipelineTally(prev => ({ ...prev, [jobId]: res.data }))
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
    setTallyLoading(prev => ({ ...prev, [jobId]: false }))
  }

  const handleDetachedPhase = async (jobId, phase, extraOpts = {}) => {
    const cfg = jobs.find(j => j.id === jobId)?.config || {}
    const body = {
      phase,
      workers: jobSettings[jobId]?.max_workers ?? cfg.max_workers ?? 4,
      rate: jobSettings[jobId]?.rate_limit ?? cfg.rate_limit ?? 4.0,
      ...extraOpts,
    }
    if (phase === 'fetch') {
      body.fetch_full = jobSettings[jobId]?.fetch_full ?? cfg.fetch_full ?? false
      body.fetch_top_n = jobSettings[jobId]?.fetch_top_n ?? cfg.fetch_top_n ?? 0
      body.max_comments = jobSettings[jobId]?.max_comments ?? cfg.max_comments ?? 10
    }
    try {
      await api.post(`/jobs/${jobId}/run-detached`, body)
      message.success(`Detached ${phase} launched in new console window`)
      setTimeout(loadJobs, 1000)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  // Legacy alias
  const handleDetachedFetch = (jobId) => handleDetachedPhase(jobId, 'fetch')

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

  // Phase view navigation — which phase's content panel is shown per job
  const [phaseView, setPhaseView] = useState({})  // jobId -> phase string
  const getPhaseView = (job) => phaseView[job.id] || BACKEND_PHASE_TO_UI[job.phase] || 'discover'

  const handleStepClick = (job, stepIndex) => {
    setPhaseView(prev => ({ ...prev, [job.id]: PHASE_STEPS[stepIndex] }))
  }

  const handleRewind = (job, targetStep) => {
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
          setPhaseView(prev => ({ ...prev, [job.id]: targetStep }))
          setTimeout(loadJobs, 500)
        } catch (err) {
          message.error(`Rewind failed: ${err.response?.data?.detail || err.message}`)
        }
      },
    })
  }

  const getStepStates = (job) => {
    const s = job.status
    const phaseNum = { discover: 0, fetch: 1, filter: 2, scrape: 3, combine: 4, done: 5 }
    const curNum = phaseNum[job.phase] ?? 0
    const states = {}

    // discover
    if (s === 'discovering' || (s === 'running' && job.phase === 'discover')) states.discover = 'active'
    else if (job.total_discovered > 0) states.discover = 'done'
    else states.discover = 'pending'

    // fetch
    const fetched = job.total_fetched || 0
    if (s === 'fetching' || s === 'previewing' || (s === 'running' && job.phase === 'fetch')) states.fetch = 'active'
    else if (fetched > 0 && fetched >= job.total_discovered && job.total_discovered > 0) states.fetch = 'done'
    else if (fetched > 0) states.fetch = 'partial'
    else states.fetch = 'pending'

    // filter
    if (s === 'filtering' || (s === 'running' && job.phase === 'filter')) states.filter = 'active'
    else if (job.total_relevant > 0 && (curNum > phaseNum.filter || s === 'filtered')) states.filter = 'done'
    else states.filter = 'pending'

    // scrape
    if (s === 'scraping' || (s === 'running' && job.phase === 'scrape')) states.scrape = 'active'
    else if (job.total_scraped > 0 && (curNum > phaseNum.scrape || s === 'scraped')) states.scrape = 'done'
    else if (job.total_scraped > 0) states.scrape = 'partial'
    else states.scrape = 'pending'

    // combine
    if (s === 'combining' || (s === 'running' && job.phase === 'combine')) states.combine = 'active'
    else if (s === 'done') states.combine = 'done'
    else states.combine = 'pending'

    // Mark the failed step
    if (s === 'failed') {
      const failedStep = BACKEND_PHASE_TO_UI[job.phase] || job.phase
      if (failedStep in states) states[failedStep] = 'error'
    }

    return states
  }

  const renderPhaseSteps = (job) => {
    const states = getStepStates(job)
    const view = getPhaseView(job)

    const stateToStepProps = (state) => {
      switch (state) {
        case 'done': return { status: 'finish' }
        case 'partial': return {
          status: 'finish',
          icon: <span style={{
            width: 24, height: 24, borderRadius: '50%', display: 'inline-flex',
            alignItems: 'center', justifyContent: 'center',
            background: '#fff7e6', border: '2px solid #fa8c16', color: '#fa8c16',
            fontSize: 14, lineHeight: 1,
          }}>✓</span>,
        }
        case 'active': return { status: 'process' }
        case 'error': return { status: 'error' }
        default: return { status: 'wait' }
      }
    }

    return (
      <Steps
        size="small"
        current={PHASE_STEPS.indexOf(view)}
        items={PHASE_STEPS.map((step) => {
          const state = states[step] || 'pending'
          const props = stateToStepProps(state)
          const isViewed = step === view
          return {
            title: <span style={{
              fontWeight: isViewed ? 600 : 400,
              borderBottom: isViewed ? '2px solid #1890ff' : 'none',
              paddingBottom: 2,
            }}>{step.charAt(0).toUpperCase() + step.slice(1)}</span>,
            ...props,
            style: { cursor: 'pointer' },
          }
        })}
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
    const isActive = ['discovering', 'fetching', 'filtering', 'scraping', 'combining', 'running'].includes(s)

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
      buttons.push(
        <Tooltip key="discover-detached-tip" title="Launch discovery in a separate console window — survives tool restarts">
          <Button key="discover-detached" size="small" icon={<ExportOutlined />}
            onClick={() => handleDetachedPhase(job.id, 'discover')}>
            Discover (detached)
          </Button>
        </Tooltip>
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
    if (s === 'previewed' || s === 'fetched') {
      buttons.push(
        <Button key="filter" size="small" type="primary" icon={<PlayCircleOutlined />}
          onClick={() => handleFilterRun(job.id, false)}>
          Run Filter
        </Button>
      )
      buttons.push(
        <Tooltip key="filter-detached-tip" title="Launch filter in a separate console window — survives tool restarts">
          <Button key="filter-detached" size="small" icon={<ExportOutlined />}
            onClick={() => handleDetachedPhase(job.id, 'filter')}>
            Filter (detached)
          </Button>
        </Tooltip>
      )
      buttons.push(
        <Tooltip key="skip-filter-tip" title="Skip filtering — include ALL fetched threads and go straight to scrape">
          <Button key="skip-filter" size="small" icon={<ThunderboltOutlined />}
            onClick={() => handleSkipFilter(job.id)}>
            Skip Filter
          </Button>
        </Tooltip>
      )
    }

    // Ingest for analysis — available once fetch is done (any phase from fetched onward)
    if (['fetched', 'filtered', 'scraped', 'done'].includes(s)) {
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
        <Tooltip key="refilter-tip" title="Archive current filter results and re-run with current settings on all items">
          <Button key="refilter" size="small" icon={<ReloadOutlined />}
            onClick={() => handleFilterRun(job.id, true)}>
            Re-filter (Fresh)
          </Button>
        </Tooltip>
      )
      buttons.push(
        <Button key="review" size="small" icon={<EyeOutlined />}
          loading={loadingReview[job.id]}
          onClick={() => loadReview(job.id)}>
          Review & Adjust
        </Button>
      )
      buttons.push(
        <Button key="scrape" size="small" icon={<PlayCircleOutlined />} onClick={() => handleAction(job.id, 'scrape')}>
          Scrape Comments
        </Button>
      )
      buttons.push(
        <Tooltip key="scrape-detached-tip" title="Launch scrape in a separate console window — survives tool restarts">
          <Button key="scrape-detached" size="small" icon={<ExportOutlined />}
            onClick={() => handleDetachedPhase(job.id, 'scrape')}>
            Scrape (detached)
          </Button>
        </Tooltip>
      )
      buttons.push(
        <Button key="combine-direct" size="small" type="primary" icon={<PlayCircleOutlined />}
          onClick={() => handleAction(job.id, 'combine')}>
          Combine (skip scrape)
        </Button>
      )
      buttons.push(
        <Tooltip key="combine-direct-detached-tip" title="Launch combine in a separate console window">
          <Button key="combine-direct-detached" size="small" icon={<ExportOutlined />}
            onClick={() => handleDetachedPhase(job.id, 'combine')}>
            Combine (detached)
          </Button>
        </Tooltip>
      )
    }
    if (s === 'scraped') {
      buttons.push(
        <Button key="combine" size="small" type="primary" icon={<PlayCircleOutlined />}
          onClick={() => handleAction(job.id, 'combine')}>
          Combine to DB
        </Button>
      )
      buttons.push(
        <Tooltip key="combine-detached-tip" title="Launch combine in a separate console window — survives tool restarts">
          <Button key="combine-detached" size="small" icon={<ExportOutlined />}
            onClick={() => handleDetachedPhase(job.id, 'combine')}>
            Combine (detached)
          </Button>
        </Tooltip>
      )
    }
    if (s === 'failed') {
      // Show phase-appropriate resume button based on where the job was when it failed
      const failedPhase = job.phase || 'discover'
      if (failedPhase === 'fetch' || (job.error_message || '').includes('while fetching')) {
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
          <Button key="resume-fetch" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'preview')}>
            Resume Fetch
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-fetch-detached-tip" title="Resume fetch in a separate console window — survives tool restarts">
            <Button key="resume-fetch-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedFetch(job.id)}>
              Resume Fetch (detached)
            </Button>
          </Tooltip>
        )
      } else if (failedPhase === 'filter' || (job.error_message || '').includes('while filtering')) {
        buttons.push(
          <Button key="resume-filter" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'filter')}>
            Resume Filter
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-filter-detached-tip" title="Resume filter in a separate console window">
            <Button key="resume-filter-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'filter')}>
              Resume Filter (detached)
            </Button>
          </Tooltip>
        )
      } else if (failedPhase === 'scrape' || (job.error_message || '').includes('while scraping')) {
        buttons.push(
          <Button key="resume-scrape" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'scrape')}>
            Resume Scrape
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-scrape-detached-tip" title="Resume scrape in a separate console window">
            <Button key="resume-scrape-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'scrape')}>
              Resume Scrape (detached)
            </Button>
          </Tooltip>
        )
      } else if (failedPhase === 'combine' || (job.error_message || '').includes('while combining')) {
        buttons.push(
          <Button key="resume-combine" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'combine')}>
            Resume Combine
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-combine-detached-tip" title="Resume combine in a separate console window">
            <Button key="resume-combine-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'combine')}>
              Resume Combine (detached)
            </Button>
          </Tooltip>
        )
      } else {
        buttons.push(
          <Button key="resume" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'resume-discover')}>
            Resume Discovery
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-discover-detached-tip" title="Resume discovery in a separate console window">
            <Button key="resume-discover-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'discover')}>
              Resume Discovery (detached)
            </Button>
          </Tooltip>
        )
      }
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
      buttons.push(
        <Tooltip key="force-fail-tip" title="If the detached process is already dead but the job still shows as running, click to confirm it's stopped so Resume buttons appear.">
          <Button key="force-fail" size="small" danger type="dashed"
            onClick={async () => {
              try {
                const res = await api.post(`/jobs/${job.id}/force-fail`)
                message.success(res.data.detail)
                setTimeout(loadJobs, 500)
              } catch (err) { message.error('Failed to mark job') }
            }}>
            Confirm Stopped
          </Button>
        </Tooltip>
      )
    }

    // Worker/rate settings — show for states where fetch or scrape can be triggered
    const showSettings = ['pending', 'discovered', 'fetched', 'filtered', 'scraped', 'discovering', 'fetching', 'filtering', 'scraping', 'combining', 'failed'].includes(s)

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

              {/* ====== Phase-specific content panels ====== */}
              {(() => {
                const view = getPhaseView(job)
                const currentPhaseIdx = phaseIndex(job.phase)
                const viewIdx = PHASE_STEPS.indexOf(view)
                const canRewind = viewIdx < currentPhaseIdx || (viewIdx === currentPhaseIdx && job.status === 'done')

                return (
                  <>
                    {/* Rewind banner — shown when viewing a past phase */}
                    {canRewind && (
                      <Alert
                        type="warning"
                        style={{ marginBottom: 12 }}
                        message={
                          <Space>
                            <span>Viewing <Text strong>{view}</Text> phase (already completed).</span>
                            <Popconfirm
                              title={`Rewind to "${view}"?`}
                              description="This will discard data from steps after this phase."
                              onConfirm={() => handleRewind(job, view)}
                              okText="Rewind"
                              okButtonProps={{ danger: true }}
                            >
                              <Button size="small" danger type="link" style={{ padding: 0 }}>Rewind to here</Button>
                            </Popconfirm>
                          </Space>
                        }
                        banner
                      />
                    )}

                    {/* === DISCOVER view === */}
                    {view === 'discover' && (
                      <>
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
                        <div style={{ marginBottom: 8 }}>
                          <Text>Discovered: <Text strong>{job.total_discovered}</Text>
                            {job.total_sources > 0 && (
                              <Text type="secondary"> ({job.sources_completed}/{job.total_sources} sources)</Text>
                            )}
                          </Text>
                          {['discovering'].includes(job.status) && job.total_sources > 0 && (
                            <Progress
                              percent={Math.round((job.sources_completed / job.total_sources) * 100)}
                              size="small"
                              style={{ maxWidth: 400, marginTop: 4 }}
                              format={() => `${job.sources_completed}/${job.total_sources} sources · ${job.total_discovered} posts`}
                            />
                          )}
                        </div>
                      </>
                    )}

                    {/* === FETCH view === */}
                    {view === 'fetch' && (
                      <div style={{ marginBottom: 8 }}>
                        <Space split={<Divider type="vertical" />}>
                          <Text>Discovered: <Text strong>{job.total_discovered}</Text></Text>
                          <Text>Fetched: <Text strong>{job.total_fetched || 0}</Text>
                            {job.total_discovered > 0 && <Text type="secondary"> / {job.total_discovered}</Text>}
                          </Text>
                        </Space>
                      </div>
                    )}

                    {/* === FILTER view === */}
                    {view === 'filter' && (
                      <>
                        {/* Topic / aspect editor */}
                        {(() => {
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

                        {/* Filter Settings */}
                        {(() => {
                          const currentPrompt = editingFilterPrompt[job.id] !== undefined
                            ? editingFilterPrompt[job.id]
                            : (cfg.filter_prompt || '')
                          const filterMode = getJobSetting(job.id, 'filter_mode', 'llm')
                          return (
                          <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}
                            title={<Text style={{ fontSize: 13 }}>Filter Settings</Text>}
                            extra={<Button size="small" type="primary" onClick={() => handleSaveFilterPrompt(job.id)}>Save</Button>}
                          >
                            <Space direction="vertical" style={{ width: '100%' }} size={8}>
                              <Space size={12} wrap>
                                <span>
                                  <Text type="secondary" style={{ fontSize: 12 }}>Mode: </Text>
                                  <Select size="small" style={{ width: 130 }}
                                    value={filterMode}
                                    onChange={v => updateJobSetting(job.id, 'filter_mode', v)}
                                    options={[
                                      { value: 'llm', label: 'LLM' },
                                      { value: 'keyword', label: 'Keyword' },
                                      { value: 'combined', label: 'Combined' },
                                    ]}
                                  />
                                </span>
                                <span>
                                  <Text type="secondary" style={{ fontSize: 12 }}>Threshold: </Text>
                                  <InputNumber size="small" min={0} max={1} step={0.05} style={{ width: 70 }}
                                    value={getJobSetting(job.id, 'relevance_threshold', 0.5)}
                                    onChange={v => updateJobSetting(job.id, 'relevance_threshold', v ?? 0.5)}
                                  />
                                </span>
                              </Space>
                              {(filterMode === 'keyword' || filterMode === 'combined') && (
                                <div>
                                  <Text type="secondary" style={{ fontSize: 12 }}>Filter Keywords (comma-separated): </Text>
                                  <Input size="small"
                                    placeholder="e.g. pricing, customer service, competitor"
                                    value={getJobSetting(job.id, 'filter_keywords_str', (cfg.filter_keywords || []).join(', '))}
                                    onChange={e => updateJobSetting(job.id, 'filter_keywords_str', e.target.value)}
                                    onBlur={e => {
                                      const kws = e.target.value.split(',').map(s => s.trim()).filter(Boolean)
                                      updateJobSetting(job.id, 'filter_keywords', kws)
                                    }}
                                  />
                                </div>
                              )}
                              {(filterMode === 'llm' || filterMode === 'combined') && (
                                <div>
                                  <Text type="secondary" style={{ fontSize: 12 }}>LLM Prompt (optional override): </Text>
                                  <Input.TextArea
                                    rows={2} size="small"
                                    placeholder="e.g. Focus on customer complaints about digital banking onboarding..."
                                    value={currentPrompt}
                                    onChange={e => setEditingFilterPrompt(prev => ({ ...prev, [job.id]: e.target.value }))}
                                  />
                                </div>
                              )}
                            </Space>
                          </Card>
                          )
                        })()}

                        {/* Filter runs history */}
                        {(() => {
                          const runs = filterRuns[job.id]?.runs || []
                          const active = runs.find(r => r.is_active)
                          const archived = runs.filter(r => !r.is_active)
                          const MODE_LABELS = { llm: 'LLM', keyword: 'Keyword', combined: 'Combined', skip: 'Skip', unknown: '?' }
                          return (
                          <Card size="small" style={{ marginBottom: 12, background: '#f8f9fb' }}
                            title={<Text style={{ fontSize: 13 }}>Active Filter Run</Text>}
                            extra={
                              <Button size="small" icon={<ReloadOutlined />}
                                onClick={() => loadFilterRuns(job.id)}>
                                Load History
                              </Button>
                            }
                          >
                            {active ? (
                              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                                <Space size={16} wrap>
                                  <span><Text type="secondary" style={{ fontSize: 12 }}>Mode: </Text><Tag size="small">{MODE_LABELS[active.mode] || active.mode}</Tag></span>
                                  {active.threshold != null && <span><Text type="secondary" style={{ fontSize: 12 }}>Threshold: </Text><Text strong style={{ fontSize: 12 }}>{active.threshold}</Text></span>}
                                  <span><Text type="secondary" style={{ fontSize: 12 }}>Kept: </Text><Text strong style={{ fontSize: 12 }}>{active.total_kept || 0} / {active.total_items || 0}</Text></span>
                                  {active.completed_at && <span><Text type="secondary" style={{ fontSize: 12 }}>Completed: </Text><Text style={{ fontSize: 12 }}>{active.completed_at.split('T')[0]}</Text></span>}
                                </Space>
                                {active.keywords?.length > 0 && (
                                  <div><Text type="secondary" style={{ fontSize: 12 }}>Keywords: </Text>{active.keywords.map(k => <Tag key={k} size="small" color="blue">{k}</Tag>)}</div>
                                )}
                                {active.prompt && <div><Text type="secondary" style={{ fontSize: 12 }}>Prompt: </Text><Text style={{ fontSize: 11, color: '#666' }}>{active.prompt.slice(0, 120)}...</Text></div>}
                              </Space>
                            ) : (
                              <Text type="secondary" style={{ fontSize: 12 }}>Click "Load History" to view filter run details</Text>
                            )}
                            {archived.length > 0 && (
                              <div style={{ marginTop: 8, borderTop: '1px solid #eee', paddingTop: 8 }}>
                                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Archived Runs ({archived.length}):</Text>
                                {archived.map(run => (
                                  <div key={run.run_id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                                    <Tag size="small" color="default">{run.run_id}</Tag>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {MODE_LABELS[run.mode] || '?'} · {run.total_kept || 0}/{run.total_items || 0} kept
                                      {run.threshold != null && ` · t=${run.threshold}`}
                                    </Text>
                                    <Popconfirm
                                      title="Restore this filter run?"
                                      description="The current active index will be archived first."
                                      onConfirm={() => handleSelectFilterRun(job.id, run.run_id)}
                                      okText="Restore"
                                    >
                                      <Button size="small" type="link" style={{ padding: 0, fontSize: 11 }}>Restore</Button>
                                    </Popconfirm>
                                  </div>
                                ))}
                              </div>
                            )}
                          </Card>
                          )
                        })()}

                        <div style={{ marginBottom: 8 }}>
                          <Space split={<Divider type="vertical" />}>
                            <Text>Fetched: <Text strong>{job.total_fetched || 0}</Text></Text>
                            <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                          </Space>
                        </div>

                        {renderReviewTable(job)}
                      </>
                    )}

                    {/* === SCRAPE view === */}
                    {view === 'scrape' && (
                      <>
                        {/* Pipeline tally snapshot */}
                        {job.total_discovered > 0 && (() => {
                          const t = pipelineTally[job.id]
                          return (
                          <Card size="small" style={{ marginBottom: 12, background: '#f6f8fa' }}
                            title={<Text style={{ fontSize: 13 }}>Pipeline Tally</Text>}
                            extra={
                              <Button size="small" icon={<ReloadOutlined />}
                                loading={!!tallyLoading[job.id]}
                                onClick={() => loadPipelineTally(job.id)}>
                                {t ? 'Refresh Snapshot' : 'Calculate Snapshot'}
                              </Button>
                            }
                          >
                            {t ? (
                              <div style={{ fontSize: 13 }}>
                                <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 6 }}>
                                  <span><Text type="secondary">Discovered: </Text><Text strong>{t.total_discovered}</Text>
                                    {t.not_yet_fetched > 0 && <Text type="warning" style={{ fontSize: 12 }}> ({t.not_yet_fetched} not yet fetched)</Text>}
                                  </span>
                                </div>
                                <div style={{ paddingLeft: 16, borderLeft: '2px solid #d9d9d9', marginBottom: 6 }}>
                                  <div style={{ marginBottom: 4 }}>
                                    <Text type="secondary">Fetched: </Text><Text strong>{t.total_fetched}</Text>
                                    <Text type="secondary" style={{ fontSize: 12 }}> — </Text>
                                    <Tag color="green" size="small">{t.fetched_complete} complete</Tag>
                                    <Tag color="orange" size="small">{t.fetched_incomplete} incomplete</Tag>
                                  </div>
                                  {t.total_filtered > 0 && (
                                    <div style={{ paddingLeft: 16, borderLeft: '2px solid #e8e8e8' }}>
                                      <div style={{ marginBottom: 4 }}>
                                        <Text type="secondary">Filtered: </Text>
                                        <Tag color="green" size="small">{t.filtered_in} in</Tag>
                                        <Tag color="red" size="small">{t.filtered_out} out</Tag>
                                      </div>
                                      <div style={{ paddingLeft: 16, borderLeft: '2px solid #f0f0f0' }}>
                                        <Text type="secondary" style={{ fontSize: 12 }}>Of {t.filtered_in} kept: </Text>
                                        <Tag size="small" color="green">{t.kept_complete} complete</Tag>
                                        <Tag size="small" color="orange">{t.kept_incomplete} need scrape</Tag>
                                        {t.kept_scraped > 0 && <Tag size="small" color="purple">{t.kept_scraped} scraped</Tag>}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <Text type="secondary" style={{ fontSize: 12 }}>Click "Calculate Snapshot" to see a detailed breakdown of the pipeline state.</Text>
                            )}
                          </Card>
                          )
                        })()}

                        <div style={{ marginBottom: 8 }}>
                          <Space split={<Divider type="vertical" />}>
                            <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                            <Text>Scraped: <Text strong>{job.total_scraped}</Text></Text>
                          </Space>
                        </div>
                      </>
                    )}

                    {/* === COMBINE view === */}
                    {view === 'combine' && (
                      <div style={{ marginBottom: 8 }}>
                        <Space split={<Divider type="vertical" />}>
                          <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                          <Text>Scraped: <Text strong>{job.total_scraped}</Text></Text>
                        </Space>
                      </div>
                    )}
                  </>
                )
              })()}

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

// Output structure hints shown in the Edit Prompt modal
const OUTPUT_STRUCTURE_HINTS = {
  identification: `{
  "identification": {
    "items": [
      {
        "source_type": "thread",  // options are "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "",
        "entities": [{"name": "ABC", "role": "subject", "confidence": 0.95}],
        "topics": ["mobile banking", "fees"],
        "entity_topics": {"ABD": ["mobile banking"], "Chase": ["fees"]}
      }
    ]
  }
}`,
  sentiment: `{
  "sentiment": {
    "items": [
      {
        "source_type": "thread",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "user123",
        "label": "negative",     // positive | negative | neutral | mixed
        "score": -0.7,           // -1.0 to +1.0
        "emotions": ["frustration"],
        "tags": ["complaint"],
        "summary": "User frustrated with account fees"
      }
    ]
  }
}`,
  entity_sentiment: `{
  "entity_sentiment": {
    "items": [
      {
        "source_type": "poster",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "user123",
        "entity": "Wells Fargo",
        "sentiment": "negative",
        "score": -0.8,
        "context": "Complained about hidden fees",
        "tags": ["complaint", "fees"]
      }
    ]
  }
}`,
  pairwise_comparison: `{
  "pairwise_comparison": {
    "comparisons": [
      {
        "source_type": "poster",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "user123",
        "entity_a": "Wells Fargo",
        "entity_b": "Chase",
        "topics": ["customer_service", "dispute_resolution"],  // multi-select topic areas
        "winner": "Chase",
        "evidence": "User says Chase resolved issue faster",
        "score_delta": 0.5  // intensity 0.1-1.0 in 0.1 increments; positive = entity_a better
      }
    ]
  }
}`,
  dimension: `{
  "dimension": {
    "dimensions": [
      {
        "source_type": "thread",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "",
        "name": "Onboarding",
        "question": "Can Bank get customers through the door?",
        "evidence": "User described switching from WF to Chase",
        "entity_scores": {"Wells Fargo": -1, "Chase": 0.5},
        "tags": ["pain_point"]
      },
      {
        "source_type": "comment",
        "comment_id": "abc123",
        "author": "commenter1",
        "name": "Servicing",
        "question": "Can Bank keep their customers happy?",
        "evidence": "Commenter praised Huntington support",
        "entity_scores": {"Huntington": 1},
        "tags": ["strength"]
      }
    ]
  }
}`,
  topic_tagging: `{
  "topic_tagging": {
    "items": [
      {
        "source_type": "thread",  // "thread" | "poster"
        "author": "",
        "entity": "Wells Fargo",
        "tag": "mobile banking",
        "confidence": 0.9,
        "evidence": "Thread discusses WF mobile app issues"
      }
    ],
    "flagged_comments": [
      {
        "comment_id": "abc123",
        "author": "commenter1",
        "reason": "Provides detailed competitor comparison",
        "topics": ["mobile banking"],
        "entity": "Chase"
      }
    ]
  }
}`,
}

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
    { title: 'Topics', width: 160,
      render: (_, r) => {
        const topics = r.topics || (r.dimension ? [r.dimension] : [])
        return topics.length > 0
          ? <Space size={2} wrap>{topics.map(t => <Tag key={t} style={{ fontSize: 10 }}>{t}</Tag>)}</Space>
          : <Text type="secondary">—</Text>
      }
    },
    { title: 'Winner', dataIndex: 'winner', width: 120,
      render: v => <Text strong>{v}</Text> },
    { title: 'Intensity', dataIndex: 'score_delta', width: 80,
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
  const [pipelineConfig, setPipelineConfig] = useState({ analyses: [], llm_groups: [], prompt_libraries: [], pipeline: 'builtin' })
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
  const [availableTags, setAvailableTags] = useState([])  // [{id, name, total_matched}]
  const [sampleSize, setSampleSize] = useState(0)  // 0 = all threads
  const [pipelinePromptPreview, setPipelinePromptPreview] = useState(null)  // null or [{group_id, model, analyses, system_prompt}]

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

      const importedPipeline = cfg?.modular?.pipeline_config
      if (importedPipeline?.analyses && importedPipeline?.llm_groups) {
        const normalized = {
          analyses: importedPipeline.analyses || [],
          llm_groups: importedPipeline.llm_groups || [],
          prefilters: importedPipeline.prefilters || [],
          prompt_libraries: importedPipeline.prompt_libraries || [],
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
        prompt_libraries: cfg.prompt_libraries || [],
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
    const newPf = { id: `filter_${idx}`, name: `Filter ${idx}`, tag_ids: [], match_mode: 'any', threshold: 0.5 }
    updatePipelineConfig({ prefilters: [...(pipelineConfig.prefilters || []), newPf] })
  }
  const updatePrefilter = (pfId, updates) => {
    updatePipelineConfig({
      prefilters: (pipelineConfig.prefilters || []).map(p => p.id === pfId ? { ...p, ...updates } : p),
    })
  }
  const removePrefilter = (pfId) => {
    updatePipelineConfig({
      prefilters: (pipelineConfig.prefilters || []).filter(p => p.id !== pfId),
    })
  }

  // Prompt Library CRUD
  const DEFAULT_LIBRARIES = [
    { id: 'topics', label: 'Topics / Tags', content: '' },
    { id: 'entities', label: 'Entities', content: '' },
  ]
  const addLibrary = () => {
    const ids = (pipelineConfig.prompt_libraries || []).map(l => l.id)
    let idx = 1
    while (ids.includes(`library_${idx}`)) idx++
    updatePipelineConfig({
      prompt_libraries: [...(pipelineConfig.prompt_libraries || []), { id: `library_${idx}`, label: `Library ${idx}`, content: '' }],
    })
  }
  const updateLibrary = (libId, updates) => {
    updatePipelineConfig({
      prompt_libraries: (pipelineConfig.prompt_libraries || []).map(l => l.id === libId ? { ...l, ...updates } : l),
    })
  }
  const removeLibrary = (libId) => {
    updatePipelineConfig({
      prompt_libraries: (pipelineConfig.prompt_libraries || []).filter(l => l.id !== libId),
    })
  }
  const initDefaultLibraries = () => {
    const existing = (pipelineConfig.prompt_libraries || []).map(l => l.id)
    const toAdd = DEFAULT_LIBRARIES.filter(d => !existing.includes(d.id))
    if (toAdd.length > 0) {
      updatePipelineConfig({
        prompt_libraries: [...(pipelineConfig.prompt_libraries || []), ...toAdd],
      })
    }
  }

  // Preview combined pipeline prompt(s)
  const handlePreviewPipelinePrompt = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    if (pipelineDirty) await savePipelineConfig()
    try {
      const res = await api.get(`/jobs/pipeline-prompt-preview/${selectedProject}`)
      setPipelinePromptPreview(res.data.groups || [])
    } catch {
      message.error('Failed to preview pipeline prompt')
    }
  }

  // Run modular pipeline
  const handleRunPipeline = async (overrides = {}) => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    const enabledAnalyses = pipelineConfig.analyses.filter(a => a.enabled)
    if (enabledAnalyses.length === 0) { message.warning('Enable at least one analysis type'); return }
    if (pipelineDirty) await savePipelineConfig()
    setPipelineRunning(true); setShowPipelineLogs(true); setPipelineLogs([])
    pipelineDoneHandled.current = false
    try {
      const res = await api.post('/jobs/run-pipeline', {
        project_id: selectedProject,
        run_name: pipelineRunName || '',
        use_preview: usePreview,
        sample_size: overrides.sample_size ?? sampleSize,
        continue_run_id: overrides.continue_run_id ?? 0,
      })
      message.success(`Pipeline started: ${res.data.run_name}`)
      setPipelineRunName('')
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start pipeline')
      setPipelineRunning(false)
    }
  }

  // Run both modular + classic as a single combined run
  const handleRunBoth = async (overrides = {}) => {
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
    if (hasModular) pipelineDoneHandled.current = false
    setRunning(hasClassic); setShowLogs(hasClassic); setLogLines([])
    try {
      const res = await api.post('/jobs/run-combined', {
        project_id: selectedProject,
        run_name: combinedName,
        classic_steps: hasClassic ? steps : [],
        use_llm_topics: false,
        use_preview: usePreview,
        sample_size: overrides.sample_size ?? sampleSize,
        continue_run_id: overrides.continue_run_id ?? 0,
      })
      message.success(`Combined analysis started: ${res.data.run_name}`)
      setPipelineRunName(''); setRunName('')
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start combined analysis')
      setPipelineRunning(false); setRunning(false)
    }
  }

  // Poll pipeline status + logs
  const pipelineDoneHandled = useRef(false)
  const fetchPipelineStatus = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/pipeline-status/${selectedProject}`)
      setPipelineStatus(res.data)
      if (res.data.state === 'done' || res.data.state === 'failed') {
        setPipelineRunning(false)
        if (!pipelineDoneHandled.current) {
          pipelineDoneHandled.current = true
          loadRuns()
          refreshHeaderRuns?.()
          if (res.data.state === 'done' && res.data.run_id) loadPipelineResults(res.data.run_id)
        }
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

      {/* Modular Analysis Pipeline */}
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

        {/* Prompt Libraries — shared context for all analyses */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <Text strong>Prompt Libraries <Text type="secondary" style={{ fontWeight: 'normal', fontSize: 12 }}>(shared context for all analyses)</Text></Text>
          <Space size={4}>
            {(pipelineConfig.prompt_libraries || []).length === 0 && (
              <Button size="small" onClick={initDefaultLibraries}>Add Defaults</Button>
            )}
            <Button size="small" icon={<PlusOutlined />} onClick={addLibrary}>Add Library</Button>
          </Space>
        </div>
        <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
          Define shared topics, entities, or other reference context here. These are injected into every LLM call
          as shared context. Use free text — you can specify whether tags are strict or just suggestions.
          Analysis-specific prompt overrides take precedence over these shared definitions.
        </Paragraph>
        {(pipelineConfig.prompt_libraries || []).map(lib => (
          <Card key={lib.id} size="small" style={{ marginBottom: 8, background: '#f9f0ff', borderColor: '#d3adf7' }}
            title={
              <Input size="small" style={{ width: 220, fontWeight: 600 }}
                value={lib.label || lib.id}
                onChange={e => updateLibrary(lib.id, { label: e.target.value })}
                placeholder="Library name"
              />
            }
            extra={
              <Button size="small" danger icon={<DeleteOutlined />}
                onClick={() => removeLibrary(lib.id)} />
            }
          >
            <Input.TextArea
              rows={4}
              value={lib.content || ''}
              onChange={e => updateLibrary(lib.id, { content: e.target.value })}
              placeholder={
                lib.id === 'topics'
                  ? 'e.g. Use these topic tags when classifying threads:\n- Mobile Banking\n- Customer Service\n- Fees & Pricing\n\nThese are suggestions — the LLM may propose additional tags if meaningful.'
                  : lib.id === 'entities'
                  ? 'e.g. The following entities (companies/brands) are of interest:\n- Wells Fargo (aliases: WF, WellsFargo)\n- Chase (aliases: JPMorgan Chase)\n\nAlways use the canonical name above.'
                  : 'Free-text reference content shared with all analyses...'
              }
              style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
            />
          </Card>
        ))}
        {(pipelineConfig.prompt_libraries || []).length > 0 && <div style={{ marginBottom: 16 }} />}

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
            No prefilters configured. Add prefilters to select threads by tag results before analysis.
            Only threads passing all prefilters will be sent to the LLM.
          </Paragraph>
        ) : (
          <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
            Prefilters select threads by existing tag results. Only threads passing all prefilters
            will be analyzed. Applies globally to all analysis types.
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
                  Select tags — threads must match to pass this filter:
                </Text>
                <Select size="small" mode="multiple" style={{ width: '100%' }}
                  placeholder="Select one or more tags"
                  value={pf.tag_ids || []}
                  onChange={v => updatePrefilter(pf.id, { tag_ids: v })}
                  options={availableTags.map(t => ({
                    value: t.id,
                    label: `${t.name} (${t.total_matched} matched)`,
                  }))}
                />
              </div>
              <Space size={12}>
                <span>
                  <Text type="secondary" style={{ fontSize: 12 }}>Match mode: </Text>
                  <Select size="small" style={{ width: 180 }} value={pf.match_mode || 'any'}
                    onChange={v => updatePrefilter(pf.id, { match_mode: v })}
                    options={[
                      { value: 'any', label: 'Any tag (OR)' },
                      { value: 'all', label: 'All tags (AND)' },
                    ]}
                  />
                </span>
                <span>
                  <Text type="secondary" style={{ fontSize: 12 }}>Score threshold: </Text>
                  <InputNumber size="small" min={0} max={1} step={0.1}
                    style={{ width: 80 }}
                    value={pf.threshold ?? 0.5}
                    onChange={v => updatePrefilter(pf.id, { threshold: v ?? 0.5 })}
                  />
                  <Text type="secondary" style={{ fontSize: 11, marginLeft: 4 }}>
                    (threads with tag score ≥ this pass)
                  </Text>
                </span>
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
        {promptModal.specId && OUTPUT_STRUCTURE_HINTS[promptModal.specId] && (
          <Collapse size="small" style={{ marginTop: 12 }} items={[{
            key: 'hint',
            label: <Text type="secondary" style={{ fontSize: 12 }}>Expected output JSON structure</Text>,
            children: (
              <pre style={{ fontSize: 11, fontFamily: 'Consolas, monospace', margin: 0,
                background: '#f5f5f5', padding: 8, borderRadius: 4, overflow: 'auto', maxHeight: 300 }}>
                {OUTPUT_STRUCTURE_HINTS[promptModal.specId]}
              </pre>
            ),
          }]} />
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
            <Tooltip title="0 = analyze all threads. Set a number to run on a random sample first.">
              <InputNumber size="small" min={0} step={100} style={{ width: 150 }}
                addonBefore="Sample" placeholder="0 = all"
                value={sampleSize || undefined} onChange={v => setSampleSize(v || 0)} />
            </Tooltip>
          </Space>
          <Space>
            <Button type="primary" size="large" icon={<RocketOutlined />}
              onClick={() => handleRunBoth()} loading={pipelineRunning || running}
              disabled={!selectedProject || (pipelineConfig.analyses.filter(a => a.enabled).length === 0 && steps.length === 0)}>
              {pipelineRunning || running ? 'Running...' : (sampleSize > 0 ? `Run Sample (${sampleSize})` : 'Run All Analysis')}
            </Button>
            <Dropdown menu={{ items: [
              { key: 'modular', label: 'Run Modular Pipeline Only', icon: <RocketOutlined />,
                disabled: !selectedProject || pipelineConfig.analyses.filter(a => a.enabled).length === 0,
                onClick: () => handleRunPipeline() },
              { key: 'classic', label: 'Run Classic Analysis Only', icon: <ThunderboltOutlined />,
                disabled: !selectedProject || steps.length === 0,
                onClick: handleRun },
            ]}} trigger={['click']}>
              <Button size="large" icon={<MoreOutlined />} />
            </Dropdown>
            <Tooltip title="Preview the full system prompt(s) that will be sent to the LLM">
              <Button size="large" icon={<EyeOutlined />}
                onClick={handlePreviewPipelinePrompt}
                disabled={!selectedProject || pipelineConfig.analyses.filter(a => a.enabled).length === 0}>
                Preview Prompt
              </Button>
            </Tooltip>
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
              { title: '', width: 220, align: 'right',
                render: (_, r) => (
                  <Space size={4} wrap>
                    {r.status === 'done' && (r.steps || []).includes('pipeline') && (
                      <Button size="small" icon={<EyeOutlined />} onClick={() => loadPipelineResults(r.id)}>
                        Results
                      </Button>
                    )}
                    {r.status === 'done' && (r.steps || []).includes('pipeline') && (
                      <Dropdown menu={{ items: [
                        { key: 'sample', label: `Sample more (${sampleSize || 500})`, icon: <PlayCircleOutlined />,
                          onClick: () => handleRunBoth({ continue_run_id: r.id, sample_size: sampleSize || 500 }) },
                        { key: 'remaining', label: 'Run remaining', icon: <PlayCircleOutlined />,
                          onClick: () => handleRunBoth({ continue_run_id: r.id, sample_size: 0 }) },
                      ]}} trigger={['click']}>
                        <Button size="small" icon={<PlayCircleOutlined />}>Continue ▾</Button>
                      </Dropdown>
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

      {/* Pipeline Prompt Preview Modal */}
      <Modal
        open={pipelinePromptPreview !== null}
        onCancel={() => setPipelinePromptPreview(null)}
        footer={null}
        width={800}
        title={<Text strong>Pipeline System Prompt Preview</Text>}
        destroyOnClose
      >
        {pipelinePromptPreview && pipelinePromptPreview.length === 0 && (
          <Alert message="No enabled analyses found. Enable at least one analysis type to preview the prompt." type="warning" showIcon />
        )}
        {pipelinePromptPreview && pipelinePromptPreview.map((g, i) => (
          <div key={g.group_id} style={{ marginBottom: i < pipelinePromptPreview.length - 1 ? 24 : 0 }}>
            <Space style={{ marginBottom: 8 }}>
              <Tag color="blue">Group {g.group_id}</Tag>
              <Tag>{g.model}</Tag>
              <Text type="secondary" style={{ fontSize: 12 }}>Analyses: {g.analyses.join(', ')}</Text>
            </Space>
            <pre style={{
              background: '#f5f5f5', padding: 16, borderRadius: 6,
              whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              fontFamily: 'Consolas, monospace', fontSize: 12,
              maxHeight: '60vh', overflow: 'auto',
              border: '1px solid #d9d9d9',
            }}>
              {g.system_prompt}
            </pre>
          </div>
        ))}
        <Paragraph type="secondary" style={{ fontSize: 11, marginTop: 8 }}>
          This is the system prompt sent to the LLM for each thread. Each LLM group sends one combined prompt with all its analyses.
          Edit individual analysis prompts, prompt libraries, or analysis guidance to change the combined result.
        </Paragraph>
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
  const [scoreDist, setScoreDist] = useState(null) // { buckets, total, samples }
  const [promptPreview, setPromptPreview] = useState(null) // string or null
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

  const handleRun = async (tagId, mode = 'full') => {
    try {
      await api.post(`/tags/${selectedProject}/${tagId}/run`, null, { params: { mode } })
      message.info(`Tagging started (${mode})...`)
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

  const handleRunDetached = async (tagId, mode = 'full') => {
    try {
      await api.post(`/tags/${selectedProject}/${tagId}/run-detached`, null, { params: { mode } })
      message.success(`Detached tagging launched (${mode})`)
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to launch detached tagging')
    }
  }

  const handleTransferToCombined = async (tagId) => {
    try {
      const res = await api.post(`/tags/${selectedProject}/${tagId}/transfer-to-combined`)
      message.info(`Transfer started: ${res.data.detail || 'processing...'}`)
      // Start polling progress
      if (progressPoll.current) clearInterval(progressPoll.current)
      progressPoll.current = setInterval(async () => {
        try {
          const r = await api.get(`/tags/${selectedProject}/${tagId}/progress`)
          const p = r.data
          setTags(prev => prev.map(t => t.id === tagId ? { ...t, _progress: p } : t))
          if (p.state === 'done' || p.state === 'failed') {
            clearInterval(progressPoll.current)
            progressPoll.current = null
            if (p.state === 'done') message.success(`Transfer complete: ${p.matched} matched of ${p.total}`)
            else message.error('Transfer failed')
            loadTags()
          }
        } catch { /* ignore */ }
      }, 1500)
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start transfer')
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
      // Also load score distribution
      try {
        const distRes = await api.get(`/tags/${selectedProject}/${tagId}/score-distribution`)
        setScoreDist(distRes.data)
      } catch { setScoreDist(null) }
    } catch (err) {
      message.error('Failed to load results')
    }
  }

  const previewPrompt = async () => {
    const userPrompt = form.getFieldValue('config') || ''
    try {
      const res = await api.post(`/tags/${selectedProject}/preview-prompt`, { prompt: userPrompt })
      setPromptPreview(res.data.system_prompt)
    } catch {
      message.error('Failed to preview prompt')
    }
  }

  if (!selectedProject) return <Alert message="Select a project first" type="info" showIcon />

  return (
    <div>
      <Card size="small" style={{ marginBottom: 16 }}
        title="Thread Tags"
        extra={
          <Space size={8}>
            <Button size="small" icon={<ReloadOutlined />} onClick={loadTags}
              loading={loading}>
              Refresh
            </Button>
            <Button type="primary" size="small" icon={<PlusOutlined />}
              onClick={() => { setCreating(true); form.resetFields() }}>
              New Tag
            </Button>
          </Space>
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
              { title: 'Source', dataIndex: 'data_source', width: 90,
                render: v => <Tag color={(v || 'combined') === 'fetched' ? 'orange' : 'default'}>{(v || 'combined').charAt(0).toUpperCase() + (v || 'combined').slice(1)}</Tag> },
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
              { title: '', width: 310, align: 'right', render: (_, r) => (
                <Space size={4}>
                  {r.total_tagged > 0 ? (
                    <Dropdown menu={{ items: [
                      { key: 'full', label: 'Re-run (full)', icon: <PlayCircleOutlined />, onClick: () => handleRun(r.id, 'full') },
                      { key: 'continue', label: 'Continue (skip tagged)', icon: <PlayCircleOutlined />, onClick: () => handleRun(r.id, 'continue') },
                    ]}} trigger={['click']}>
                      <Button size="small" icon={<PlayCircleOutlined />}
                        loading={r._progress?.state === 'running'}>
                        Run ▾
                      </Button>
                    </Dropdown>
                  ) : (
                    <Button size="small" onClick={() => handleRun(r.id)} icon={<PlayCircleOutlined />}
                      loading={r._progress?.state === 'running'}>
                      Run
                    </Button>
                  )}
                  {r.total_tagged > 0 ? (
                    <Dropdown menu={{ items: [
                      { key: 'full', label: 'Detached (full)', icon: <RocketOutlined />, onClick: () => handleRunDetached(r.id, 'full') },
                      { key: 'continue', label: 'Detached (continue)', icon: <RocketOutlined />, onClick: () => handleRunDetached(r.id, 'continue') },
                    ]}} trigger={['click']}>
                      <Tooltip title="Run in detached console window">
                        <Button size="small" icon={<RocketOutlined />}>▾</Button>
                      </Tooltip>
                    </Dropdown>
                  ) : (
                    <Tooltip title="Run in detached console window">
                      <Button size="small" onClick={() => handleRunDetached(r.id)} icon={<RocketOutlined />} />
                    </Tooltip>
                  )}
                  {r.total_tagged > 0 && (
                    <Button size="small" icon={<EyeOutlined />}
                      onClick={() => loadResults(r.id, r.name)}>
                      Results
                    </Button>
                  )}
                  {(r.data_source || 'combined') === 'fetched' && r.total_tagged > 0 && (
                    <Popconfirm
                      title="Transfer tag results to Combined?"
                      description="Reuses results for fully-fetched threads; re-runs LLM for threads with new content."
                      onConfirm={() => handleTransferToCombined(r.id)}
                    >
                      <Tooltip title="Transfer fetched tag results to combined (DB) threads">
                        <Button size="small" icon={<ExportOutlined />} />
                      </Tooltip>
                    </Popconfirm>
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
          initialValues={editTag || { method: 'llm', model: 'gpt-4.1-nano', data_source: 'combined' }}
          onFinish={editTag ? handleUpdate : handleCreate}
          key={editTag?.id || 'new'}
        >
          <Form.Item name="name" label="Tag Name" rules={[{ required: true }]}>
            <Input placeholder="e.g. mentions_wells_fargo, mobile_banking, competitor_comparison" />
          </Form.Item>
          <Form.Item name="data_source" label="Data Source"
            tooltip="Combined = imported RawPost rows (after combine phase). Fetched = staging fetched.jsonl files (available earlier in pipeline).">
            <Select options={[
              { value: 'combined', label: 'Combined (DB)' },
              { value: 'fetched', label: 'Fetched (staging JSONL)' },
            ]} />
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
                <Button size="small" icon={<EyeOutlined />} onClick={previewPrompt}
                  style={{ marginBottom: 12 }}>
                  Preview Full Prompt
                </Button>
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

      {/* Prompt Preview modal */}
      <Modal
        open={promptPreview !== null}
        onCancel={() => setPromptPreview(null)}
        footer={null}
        width={700}
        title={<Text strong>Full System Prompt (sent to LLM)</Text>}
        destroyOnClose
      >
        <pre style={{
          background: '#f5f5f5', padding: 16, borderRadius: 6,
          whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          fontFamily: 'Consolas, monospace', fontSize: 12,
          maxHeight: '70vh', overflow: 'auto',
          border: '1px solid #d9d9d9',
        }}>
          {promptPreview}
        </pre>
        <Paragraph type="secondary" style={{ fontSize: 11, marginTop: 8 }}>
          Your prompt is shown at the top. The system instructions below it are added automatically.
          Adjust your prompt in the edit form to change the combined result.
        </Paragraph>
      </Modal>

      {/* Results modal */}
      <Modal
        open={!!resultsModal}
        onCancel={() => { setResultsModal(null); setScoreDist(null) }}
        footer={null}
        width="80vw"
        style={{ top: 20 }}
        title={<Text strong>Tag Results: {resultsModal?.name}</Text>}
        destroyOnClose
      >
        {/* Score Distribution */}
        {scoreDist && scoreDist.buckets && scoreDist.buckets.length > 0 && (
          <div style={{ marginBottom: 16, padding: '12px 16px', background: '#fafafa', borderRadius: 6, border: '1px solid #f0f0f0' }}>
            <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
              Score Distribution ({scoreDist.total} threads)
            </Text>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 80 }}>
              {scoreDist.buckets.map((b, i) => {
                const maxCount = Math.max(...scoreDist.buckets.map(x => x.count), 1)
                const height = Math.max(2, (b.count / maxCount) * 70)
                const isGreen = b.min >= 0.5
                return (
                  <Tooltip key={i} title={`Score ${b.min.toFixed(1)}: ${b.count} threads`}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1 }}>
                      <Text style={{ fontSize: 9, color: '#999' }}>{b.count > 0 ? b.count : ''}</Text>
                      <div style={{
                        width: '100%', height, maxWidth: 40,
                        background: isGreen ? '#52c41a' : '#ff4d4f',
                        borderRadius: '2px 2px 0 0',
                        opacity: b.count > 0 ? 0.8 : 0.2,
                      }} />
                      <Text style={{ fontSize: 9, color: '#999' }}>{b.min.toFixed(1)}</Text>
                    </div>
                  </Tooltip>
                )
              })}
            </div>
            {scoreDist.samples && scoreDist.samples.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12, color: '#666' }}>
                  Sample posts at different score levels
                </summary>
                <div style={{ marginTop: 4, maxHeight: 200, overflow: 'auto' }}>
                  {scoreDist.samples.map((s, i) => (
                    <div key={i} style={{ fontSize: 11, padding: '2px 0', borderBottom: '1px solid #f5f5f5' }}>
                      <Tag color={s.score >= 0.5 ? 'green' : 'red'} style={{ fontSize: 10 }}>{s.score.toFixed(1)}</Tag>
                      {s.subreddit && <Text type="secondary" style={{ fontSize: 10 }}>r/{s.subreddit} · </Text>}
                      <a href={s.source_url} target="_blank" rel="noopener noreferrer">{s.title || s.source_url}</a>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}
        <Space style={{ marginBottom: 12 }}>
          <Select size="small" value={resultsFilter} onChange={f => loadResults(resultsModal.tag_id, resultsModal.name, 1, f)}
            options={[
              { value: 'all', label: 'All threads' },
              { value: 'matched', label: 'Yes (1.0)' },
              { value: 'uncertain', label: 'Uncertain (0.5)' },
              { value: 'unmatched', label: 'No (0.0)' },
            ]} style={{ width: 160 }} />
          <Text type="secondary" style={{ fontSize: 12 }}>{results.total} threads</Text>
        </Space>
        {/* Bulk resolve uncertain bar */}
        {(() => {
          const uncertainBucket = scoreDist?.buckets?.find(b => b.score === 0.5)
          const uncertainCount = uncertainBucket?.count || 0
          if (uncertainCount === 0) return null
          return (
            <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 6, display: 'flex', alignItems: 'center', gap: 12 }}>
              <Text style={{ fontSize: 13 }}><strong>{uncertainCount}</strong> uncertain items remaining</Text>
              <Button size="small" type="primary"
                onClick={async () => {
                  await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/resolve-uncertain`, { score: 1 })
                  message.success(`Resolved ${uncertainCount} uncertain → Yes`)
                  loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                }}>Treat all as Yes</Button>
              <Button size="small" danger
                onClick={async () => {
                  await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/resolve-uncertain`, { score: 0 })
                  message.success(`Resolved ${uncertainCount} uncertain → No`)
                  loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                }}>Treat all as No</Button>
            </div>
          )
        })()}
        {resultsFilter === 'uncertain' && results.items?.length > 0 && (
          <Space size={4} style={{ marginBottom: 8 }}>
            <Button size="small" type="primary"
              onClick={async () => {
                const ids = results.items.filter(r => !r.reviewed).map(r => r.id)
                if (!ids.length) { message.info('All items on this page already reviewed'); return }
                await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids, score: 1 })
                message.success(`Marked ${ids.length} as Yes`)
                loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
              }}>
              Mark page Yes
            </Button>
            <Button size="small" danger
              onClick={async () => {
                const ids = results.items.filter(r => !r.reviewed).map(r => r.id)
                if (!ids.length) { message.info('All items on this page already reviewed'); return }
                await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids, score: 0 })
                message.success(`Marked ${ids.length} as No`)
                loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
              }}>
              Mark page No
            </Button>
          </Space>
        )}
        <Table dataSource={results.items} rowKey="id" size="small"
          pagination={{
            current: resultsPage, pageSize: 50, total: results.total,
            onChange: p => loadResults(resultsModal.tag_id, resultsModal.name, p, resultsFilter),
            size: 'small',
          }}
          columns={[
            { title: 'Thread', dataIndex: 'title', ellipsis: true,
              render: (v, r) => <a href={r.source_url} target="_blank" rel="noopener noreferrer">{v || r.source_url}</a> },
            { title: 'Subreddit', dataIndex: 'subreddit', width: 140 },
            { title: 'Score', dataIndex: 'score', width: 160, align: 'center',
              render: (v, r) => {
                if (v === 0.5 && !r.reviewed) {
                  return (
                    <Space size={4}>
                      <Tag color="orange" style={{ margin: 0 }}>?</Tag>
                      <Button size="small" type="primary" style={{ fontSize: 11, padding: '0 8px', height: 22 }}
                        onClick={async () => {
                          await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids: [r.id], score: 1 })
                          loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                        }}>Yes</Button>
                      <Button size="small" danger style={{ fontSize: 11, padding: '0 8px', height: 22 }}
                        onClick={async () => {
                          await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids: [r.id], score: 0 })
                          loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                        }}>No</Button>
                    </Space>
                  )
                }
                const label = v >= 1.0 ? 'Yes' : v <= 0.0 ? 'No' : 'Uncertain'
                return <Tag color={v >= 1.0 ? 'green' : v <= 0.0 ? 'red' : 'orange'}>{label}</Tag>
              }
            },
            { title: 'Reviewed', dataIndex: 'reviewed', width: 80, align: 'center',
              render: v => v ? <Tag color="blue">Human</Tag> : <Tag>LLM</Tag> },
          ]}
        />
      </Modal>
    </div>
  )
}

// =====================================================
// Meta-Analysis Tab
// =====================================================
function MetaAnalysisConfigTab({ selectedProject, contextProjectId, contextRunId }) {
  const [runs, setRuns] = useState([])
  const [selectedRunId, setSelectedRunId] = useState(null)
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryResult, setSummaryResult] = useState(null)
  const [compLoading, setCompLoading] = useState(false)
  const [compResult, setCompResult] = useState(null)
  const [dateLoading, setDateLoading] = useState(false)
  const [dateResult, setDateResult] = useState(null)

  // Tag consolidation — 4-step flow
  const [freqLoading, setFreqLoading] = useState(false)
  const [freqResult, setFreqResult] = useState(null)
  const [consolidateLoading, setConsolidateLoading] = useState(false)
  const [consolidateResult, setConsolidateResult] = useState(null)
  const [targetCategories, setTargetCategories] = useState(15)
  const [mapLoading, setMapLoading] = useState(false)
  const [mapResult, setMapResult] = useState(null)
  const mapPollRef = useRef(null)
  const [applyLoading, setApplyLoading] = useState(false)
  const [applyResult, setApplyResult] = useState(null)
  const [kwLoading, setKwLoading] = useState(false)
  const [kwResult, setKwResult] = useState(null)

  // LLM model & workers for meta-analysis
  const [metaModel, setMetaModel] = useState('gpt-5.4-mini')
  const [metaWorkers, setMetaWorkers] = useState(6)
  const [availableModels, setAvailableModels] = useState(['gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-5-mini', 'gpt-5.4-mini', 'gpt-5.1'])

  // Sentiment clustering
  const [clusterLoading, setClusterLoading] = useState(false)
  const [clusterResult, setClusterResult] = useState(null)
  const [clusterMaxItems, setClusterMaxItems] = useState(400)

  // Co-mention pair comparison
  const [pairLoading, setPairLoading] = useState(false)
  const [pairResult, setPairResult] = useState(null)
  const [pairMaxContexts, setPairMaxContexts] = useState(400)
  const [pairMinComentions, setPairMinComentions] = useState(1)
  const [pairTargetOnly, setPairTargetOnly] = useState(false)

  // Dimension cell meta-analysis
  const [dimCellLoading, setDimCellLoading] = useState(false)
  const [dimCellResult, setDimCellResult] = useState(null)
  const [dimCellTargetOnly, setDimCellTargetOnly] = useState(false)

  // Dimension cell tags meta-analysis
  const [dimTagsLoading, setDimTagsLoading] = useState(false)
  const [dimTagsResult, setDimTagsResult] = useState(null)

  // Dimension name consolidation
  const [dimConsolLoading, setDimConsolLoading] = useState(false)
  const [dimConsolResult, setDimConsolResult] = useState(null)
  const [dimConsolApplyLoading, setDimConsolApplyLoading] = useState(false)
  const [dimCanonicalInput, setDimCanonicalInput] = useState('Onboarding, Servicing, Retention and Value')

  // Thread content index
  const [indexLoading, setIndexLoading] = useState(false)
  const [indexStatus, setIndexStatus] = useState(null)

  // Semantic map (ada embeddings + UMAP)
  const [semanticLoading, setSemanticLoading] = useState(false)
  const [semanticStatus, setSemanticStatus] = useState(null)

  // Last-run timestamps
  const [status, setStatus] = useState({})

  // Meta-analysis prompt editing
  const [metaPrompts, setMetaPrompts] = useState({})
  const [metaPromptModal, setMetaPromptModal] = useState({ open: false, metaType: '', slotKey: '', label: '' })
  const [metaPromptText, setMetaPromptText] = useState('')

  // Batch run
  const [batchSelected, setBatchSelected] = useState([])
  const [batchRunning, setBatchRunning] = useState(false)
  const [batchProgress, setBatchProgress] = useState(null)

  // Repair scan/fix
  const [repairScan, setRepairScan] = useState(null)  // {total, ok, issues, breakdown, samples}
  const [repairLoading, setRepairLoading] = useState(false)
  const [repairFixResult, setRepairFixResult] = useState(null)  // {stats, unfixable}

  // Heatmap entity scope
  const [heatmapEntityScope, setHeatmapEntityScope] = useState('all')

  const fetchStatus = useCallback((rid) => {
    if (!rid) return
    api.get('/jobs/meta-analysis/status', { params: { run_id: rid } })
      .then(r => setStatus(r.data || {}))
      .catch(() => setStatus({}))
  }, [])

  useEffect(() => {
    api.get('/jobs/meta-analysis/available-models').then(r => {
      if (r.data?.models?.length) setAvailableModels(r.data.models)
    }).catch(() => {})
  }, [])

  useEffect(() => {
    if (!selectedProject) return
    api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
      .then(r => {
        const list = (Array.isArray(r.data) ? r.data : []).filter(x => x.status === 'done')
        setRuns(list)
        // If same project as dashboard, use the dashboard's selected run
        if (selectedProject === contextProjectId && contextRunId && list.some(x => x.id === contextRunId)) {
          setSelectedRunId(contextRunId)
        } else if (list.length > 0) {
          setSelectedRunId(list[list.length - 1].id)
        }
      }).catch(() => setRuns([]))
  }, [selectedProject, contextProjectId, contextRunId])

  useEffect(() => { fetchStatus(selectedRunId) }, [selectedRunId, fetchStatus])

  // Fetch thread index status when project changes
  useEffect(() => {
    if (!selectedProject) return
    api.get('/jobs/meta-analysis/thread-index-status', { params: { project_id: selectedProject } })
      .then(r => setIndexStatus(r.data))
      .catch(() => setIndexStatus(null))
  }, [selectedProject])

  // Fetch semantic map status when run changes
  useEffect(() => {
    if (!selectedRunId) return
    api.get('/jobs/semantic-map/status', { params: { run_id: selectedRunId } })
      .then(r => setSemanticStatus(r.data))
      .catch(() => setSemanticStatus(null))
  }, [selectedRunId])

  const runAction = async (url, setLoading, setResult) => {
    if (!selectedRunId) { message.warning('Select a run first'); return }
    setLoading(true)
    try {
      const r = await api.post(url, { project_id: selectedProject, run_id: selectedRunId })
      setResult(r.data)
      message.success('Done')
      fetchStatus(selectedRunId)
    } catch { message.error('Failed') }
    finally { setLoading(false) }
  }

  // --- Meta prompt helpers ---
  const loadMetaPrompts = useCallback(() => {
    if (!selectedProject) return
    api.get(`/jobs/meta-analysis/prompts/${selectedProject}`)
      .then(r => setMetaPrompts(r.data || {}))
      .catch(() => {})
  }, [selectedProject])

  useEffect(() => { loadMetaPrompts() }, [loadMetaPrompts])

  const openMetaPromptModal = (metaType, slotKey, label) => {
    const info = metaPrompts[metaType]?.prompts?.[slotKey]
    setMetaPromptText(info?.override || info?.active || '')
    setMetaPromptModal({ open: true, metaType, slotKey, label })
  }

  const saveMetaPrompt = async () => {
    const { metaType, slotKey } = metaPromptModal
    const defaultText = metaPrompts[metaType]?.prompts?.[slotKey]?.default || ''
    const isDefault = metaPromptText.trim() === defaultText.trim()
    // Build full overrides object
    const current = {}
    for (const [mt, info] of Object.entries(metaPrompts)) {
      for (const [sk, pinfo] of Object.entries(info.prompts || {})) {
        if (pinfo.override) {
          if (!current[mt]) current[mt] = {}
          current[mt][sk] = pinfo.override
        }
      }
    }
    if (isDefault) {
      if (current[metaType]) delete current[metaType][slotKey]
      if (current[metaType] && !Object.keys(current[metaType]).length) delete current[metaType]
    } else {
      if (!current[metaType]) current[metaType] = {}
      current[metaType][slotKey] = metaPromptText
    }
    try {
      await api.put(`/jobs/meta-analysis/prompts/${selectedProject}`, current)
      message.success('Prompt saved')
      loadMetaPrompts()
    } catch { message.error('Failed to save prompt') }
    setMetaPromptModal({ open: false, metaType: '', slotKey: '', label: '' })
  }

  const resetMetaPrompt = () => {
    const { metaType, slotKey } = metaPromptModal
    setMetaPromptText(metaPrompts[metaType]?.prompts?.[slotKey]?.default || '')
  }

  const isMetaPromptModified = (metaType, slotKey) => {
    return !!metaPrompts[metaType]?.prompts?.[slotKey]?.override
  }

  const promptEditBtn = (metaType, slotKey, label) => (
    <Tooltip title={`Edit prompt${isMetaPromptModified(metaType, slotKey) ? ' (customized)' : ''}`}>
      <Button size="small" type="text"
        icon={<EditOutlined style={isMetaPromptModified(metaType, slotKey) ? { color: '#fa8c16' } : {}} />}
        onClick={() => openMetaPromptModal(metaType, slotKey, label)} />
    </Tooltip>
  )

  // --- Batch run ---
  const BATCH_ITEMS = [
    { key: 'summarize', label: 'Cross-Thread Summarization', hasLLM: true },
    { key: 'comparison', label: 'Comparison Context', hasLLM: true },
    { key: 'keyword_cleanup', label: 'Keyword Cleanup', hasLLM: true },
    { key: 'sentiment_cluster', label: 'Sentiment Clustering (Polarity)', hasLLM: true },
    { key: 'sentiment_cluster_tags_post', label: 'Sentiment Clustering (Tags) — Post', hasLLM: true },
    { key: 'sentiment_cluster_tags_comment', label: 'Sentiment Clustering (Tags) — Comment', hasLLM: true },
    { key: 'sentiment_cluster_tags_all', label: 'Sentiment Clustering (Tags) — All', hasLLM: true },
    { key: 'sentiment_cluster_discovery_post', label: 'Sentiment Clustering (Discovery) — Post', hasLLM: true },
    { key: 'sentiment_cluster_discovery_comment', label: 'Sentiment Clustering (Discovery) — Comment', hasLLM: true },
    { key: 'sentiment_cluster_discovery_all', label: 'Sentiment Clustering (Discovery) — All', hasLLM: true },
    { key: 'comention_pairs_post', label: 'Co-Mention Pairs — Post', hasLLM: true },
    { key: 'comention_pairs_comment', label: 'Co-Mention Pairs — Comment', hasLLM: true },
    { key: 'comention_pairs_all', label: 'Co-Mention Pairs — All', hasLLM: true },
    { key: 'dimension_cells', label: 'Dimension Cell Summaries + Tags', hasLLM: true },
    { key: 'heatmap_cells_post', label: 'Heatmap Cell Insights — Post', hasLLM: true },
    { key: 'heatmap_cells_comment', label: 'Heatmap Cell Insights — Comment', hasLLM: true },
    { key: 'heatmap_cells_all', label: 'Heatmap Cell Insights — All', hasLLM: true },
    { key: 'thread_index', label: 'Thread Content Index', hasLLM: false },
    { key: 'semantic_map', label: 'Semantic Map (Ada Embeddings + PCA)', hasLLM: false },
    { key: 'backfill_dates', label: 'Backfill Dates', hasLLM: false },
  ]

  const runBatch = async () => {
    if (!selectedRunId) { message.warning('Select a run first'); return }
    if (!batchSelected.length) { message.warning('Select at least one analysis'); return }
    setBatchRunning(true)
    let completed = 0
    setBatchProgress({ total: batchSelected.length, completed: 0, current: '' })
    for (const key of batchSelected) {
      setBatchProgress(p => ({ ...p, current: BATCH_ITEMS.find(b => b.key === key)?.label || key, completed }))
      try {
        if (key === 'summarize') {
          await api.post('/jobs/meta-analysis/summarize', { project_id: selectedProject, run_id: selectedRunId })
        } else if (key === 'comparison') {
          await api.post('/jobs/meta-analysis/comparison-context', { project_id: selectedProject, run_id: selectedRunId })
        } else if (key === 'keyword_cleanup') {
          await api.post('/jobs/meta-analysis/keyword-cleanup', { project_id: selectedProject, run_id: selectedRunId })
        } else if (key === 'sentiment_cluster') {
          await api.post('/jobs/meta-analysis/sentiment-cluster', {
            project_id: selectedProject, run_id: selectedRunId,
            max_items: clusterMaxItems, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 300000 })
        } else if (key.startsWith('sentiment_cluster_tags_')) {
          const sl = key.replace('sentiment_cluster_tags_', '')
          await api.post('/jobs/meta-analysis/sentiment-cluster-tags', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 300000 })
        } else if (key.startsWith('sentiment_cluster_discovery_')) {
          const sl = key.replace('sentiment_cluster_discovery_', '')
          await api.post('/jobs/meta-analysis/sentiment-cluster-discovery', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, sample_size: 300, batch_size: 50,
            model: metaModel, max_workers: metaWorkers,
          }, { timeout: 600000 })
        } else if (key.startsWith('comention_pairs_')) {
          const sl = key.replace('comention_pairs_', '')
          await api.post('/jobs/meta-analysis/comention-pairs', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, max_contexts: pairMaxContexts, min_comentions: pairMinComentions,
            target_only: pairTargetOnly, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 300000 })
        } else if (key === 'dimension_cells') {
          await api.post('/jobs/meta-analysis/dimension-cells', {
            project_id: selectedProject, run_id: selectedRunId,
            model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly,
          }, { timeout: 300000 })
          await api.post('/jobs/meta-analysis/dimension-cell-tags', {
            project_id: selectedProject, run_id: selectedRunId,
            model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly,
          }, { timeout: 300000 })
        } else if (key.startsWith('heatmap_cells_')) {
          const sl = key.replace('heatmap_cells_', '')
          await api.post('/jobs/meta-analysis/heatmap-cells', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, entity_scope: heatmapEntityScope, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 600000 })
        } else if (key === 'thread_index') {
          await api.post('/jobs/meta-analysis/build-thread-index', { project_id: selectedProject }, { timeout: 120000 })
        } else if (key === 'semantic_map') {
          await api.post('/jobs/semantic-map/build-embeddings', {
            project_id: selectedProject, run_id: selectedRunId,
            min_abs_score: 0.5, include_comments: true, max_items: 5000,
          }, { timeout: 300000 })
          await api.post('/jobs/semantic-map/build-umap', { run_id: selectedRunId }, { timeout: 120000 })
        } else if (key === 'backfill_dates') {
          await api.post('/jobs/meta-analysis/backfill-dates', { project_id: selectedProject, run_id: selectedRunId })
        }
      } catch (err) {
        message.error(`${key} failed`)
      }
      completed++
    }
    setBatchProgress(p => ({ ...p, completed, current: '' }))
    fetchStatus(selectedRunId)
    message.success(`Batch complete: ${completed}/${batchSelected.length} tasks`)
    setBatchRunning(false)
  }

  if (!selectedProject) return <Alert type="info" message="Select a project first." />

  const lastRun = (key) => {
    const ts = status[key]
    if (!ts) return null
    return <Text type="secondary" style={{ fontSize: 10 }}>Last run: {new Date(ts).toLocaleString()}</Text>
  }

  return (
    <div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }}
        message="Run LLM-powered meta-analysis across all pipeline results for a completed run. Results are saved as v2 versions — originals are never overwritten." />

      <Space style={{ marginBottom: 12 }}>
        <Text type="secondary">Analysis Run:</Text>
        <Select style={{ width: 280 }} value={selectedRunId} onChange={v => {
            setSelectedRunId(v); setSummaryResult(null); setCompResult(null); setDateResult(null); setFreqResult(null); setConsolidateResult(null); setMapResult(null); setApplyResult(null); setKwResult(null); setClusterResult(null); setPairResult(null)
            if (mapPollRef.current) { clearInterval(mapPollRef.current); mapPollRef.current = null }
            // Auto-load cached consolidation state
            if (v) {
              api.get(`/jobs/meta-analysis/tag-consolidation-cache/${v}`).then(r => {
                const d = r.data || {}
                if (d.frequency) setFreqResult(d.frequency)
                if (d.categories) setConsolidateResult(d.categories)
                if (d.mappings) setMapResult({ state: 'done', done: (d.mappings.mappings || []).length, total: (d.mappings.mappings || []).length, mappings: d.mappings.mappings || [], categories: d.mappings.categories || [] })
              }).catch(() => {})
            }
          }}
          placeholder="Select a completed run"
          options={runs.map(r => ({ value: r.id, label: `${r.name} (run #${r.id})` }))} />
        <Button size="small" icon={<ReloadOutlined />} onClick={() => {
          api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
            .then(r => setRuns((Array.isArray(r.data) ? r.data : []).filter(x => x.status === 'done')))
            .catch(() => {})
        }}>Refresh</Button>
      </Space>
      <Space style={{ marginBottom: 16 }}>
        <Text type="secondary">LLM Model:</Text>
        <Select size="small" style={{ width: 160 }} value={metaModel} onChange={setMetaModel}
          options={availableModels.map(m => ({ value: m, label: m }))} />
        <Text type="secondary">Workers:</Text>
        <InputNumber size="small" min={1} max={20} value={metaWorkers} onChange={v => setMetaWorkers(v ?? 6)} style={{ width: 65 }} />
      </Space>

      {/* Data Quality / Repair Card */}
      <Card size="small" style={{ marginBottom: 16, borderColor: repairScan?.issues > 0 ? '#faad14' : '#d9d9d9' }}
        title={<span>Data Quality {repairScan && (
          repairScan.issues > 0
            ? <Tag color="warning" style={{ marginLeft: 8 }}>{repairScan.issues} issues</Tag>
            : <Tag color="success" style={{ marginLeft: 8 }}>All OK</Tag>
        )}</span>}
        extra={<Space>
          <Button size="small" icon={<SearchOutlined />} loading={repairLoading}
            disabled={!selectedRunId}
            onClick={async () => {
              setRepairLoading(true); setRepairScan(null); setRepairFixResult(null)
              try {
                const r = await api.get('/jobs/meta-analysis/repair-scan', { params: { run_id: selectedRunId } })
                setRepairScan(r.data)
              } catch { message.error('Failed to scan results') }
              setRepairLoading(false)
            }}>Scan</Button>
          {repairScan?.issues > 0 && (
            <Button size="small" type="primary" icon={<ToolOutlined />} loading={repairLoading}
              onClick={async () => {
                setRepairLoading(true); setRepairFixResult(null)
                try {
                  const r = await api.post('/jobs/meta-analysis/repair-fix', {
                    run_id: selectedRunId, model: metaModel, max_workers: metaWorkers,
                  }, { timeout: 300000 })
                  setRepairFixResult(r.data)
                  // Re-scan to update counts
                  const s = await api.get('/jobs/meta-analysis/repair-scan', { params: { run_id: selectedRunId } })
                  setRepairScan(s.data)
                  message.success(`Repair complete: ${r.data?.stats?.fixed_programmatic || 0} programmatic + ${r.data?.stats?.fixed_llm || 0} LLM fixes`)
                } catch { message.error('Repair failed') }
                setRepairLoading(false)
              }}>Repair</Button>
          )}
        </Space>}>
        {!repairScan && <Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>Scan a run to check for malformed result rows (truncated output, bad JSON, etc.).</Paragraph>}
        {repairScan && (
          <div>
            <Space wrap style={{ marginBottom: repairScan.samples?.length ? 8 : 0 }}>
              <Text style={{ fontSize: 12 }}>Total: {repairScan.total}</Text>
              <Tag color="green">{repairScan.ok} OK</Tag>
              {repairScan.breakdown.parse_error > 0 && <Tag color="red">{repairScan.breakdown.parse_error} parse errors</Tag>}
              {repairScan.breakdown.bad_items > 0 && <Tag color="orange">{repairScan.breakdown.bad_items} bad items</Tag>}
              {repairScan.breakdown.error_truncated > 0 && <Tag color="volcano">{repairScan.breakdown.error_truncated} truncated</Tag>}
              {repairScan.breakdown.error_other > 0 && <Tag color="default">{repairScan.breakdown.error_other} other errors</Tag>}
            </Space>
            {repairScan.samples?.length > 0 && (
              <Table size="small" dataSource={repairScan.samples} rowKey="id" pagination={false}
                style={{ fontSize: 11 }}
                columns={[
                  { title: 'Category', dataIndex: 'category', width: 110, render: v => <Tag color={v === 'parse_error' ? 'red' : v === 'bad_items' ? 'orange' : v === 'error_truncated' ? 'volcano' : 'default'}>{v}</Tag> },
                  { title: 'Spec', dataIndex: 'spec_id', width: 130 },
                  { title: 'URL', dataIndex: 'source_url', ellipsis: true },
                  { title: 'Snippet', dataIndex: 'snippet', ellipsis: true, width: 250 },
                ]}
              />
            )}
          </div>
        )}
        {repairFixResult && (
          <Alert type="info" showIcon style={{ marginTop: 8 }}
            message={`Fixed ${repairFixResult.stats.fixed_programmatic} programmatically + ${repairFixResult.stats.fixed_llm} via LLM. ${repairFixResult.stats.unfixable} unfixable.`}
            description={repairFixResult.unfixable?.length > 0 ? (
              <div style={{ fontSize: 11, marginTop: 4 }}>
                {repairFixResult.unfixable.slice(0, 10).map((u, i) => (
                  <div key={i}><Text code>{u.spec_id}</Text> — {u.reason}</div>
                ))}
              </div>
            ) : null} />
        )}
      </Card>

      <div style={{ display: 'flex', gap: 16 }}>
        {/* Cross-Thread Summarization */}
        <Card size="small" title={<span>Cross-Thread Summarization {promptEditBtn('summarize', 'system', 'Cross-Thread Summarization')}{lastRun('summarize') && <div>{lastRun('summarize')}</div>}</span>} style={{ flex: 1 }}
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
        <Card size="small" title={<span>Comparison Context {promptEditBtn('comparison', 'system', 'Comparison Context')}{lastRun('comparison') && <div>{lastRun('comparison')}</div>}</span>} style={{ flex: 1 }}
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

        {/* Tag Consolidation (4-step) */}
        <Card size="small" title={<span>Tag Consolidation {promptEditBtn('tag_consolidate', 'system', 'Tag Consolidation')}{lastRun('tag_consolidation') && <div>{lastRun('tag_consolidation')}</div>}</span>} style={{ flex: 1 }}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            4-step flow: (1) Build frequency table, (2) LLM generates categories, (3) LLM maps tags → categories (batched, async), (4) Apply mappings. Originals are preserved; a <code>consolidated_tag</code> key is added alongside.
          </Paragraph>

          {/* Load cached results from previous runs */}
          <div style={{ marginTop: 8, marginBottom: 8 }}>
            <Button size="small" icon={<ReloadOutlined />} disabled={!selectedRunId}
              onClick={async () => {
                try {
                  const r = await api.get(`/jobs/meta-analysis/tag-consolidation-cache/${selectedRunId}`)
                  const d = r.data || {}
                  let loaded = []
                  if (d.frequency) { setFreqResult(d.frequency); loaded.push('frequencies') }
                  if (d.categories) { setConsolidateResult(d.categories); loaded.push('categories') }
                  if (d.mappings && d.mappings.mappings) {
                    setMapResult({ state: 'done', done: d.mappings.mappings.length, total: d.mappings.mappings.length, mappings: d.mappings.mappings, categories: d.mappings.categories || [] })
                    loaded.push('mappings')
                  }
                  if (loaded.length) message.success(`Loaded cached: ${loaded.join(', ')}`)
                  else message.info('No cached results found for this run')
                } catch { message.error('Failed to load cache') }
              }}>Load Cached Results</Button>
          </div>

          {/* Step 1: Frequency Table */}
          <div style={{ marginTop: 8 }}>
            <Button size="small" icon={<ThunderboltOutlined />} loading={freqLoading} disabled={!selectedRunId}
              onClick={async () => {
                setFreqLoading(true); setConsolidateResult(null); setMapResult(null); setApplyResult(null)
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

              {/* Step 2: LLM Category Generation */}
              <Divider style={{ margin: '8px 0' }} />
              <Space>
                <Text type="secondary" style={{ fontSize: 11 }}>Target categories:</Text>
                <InputNumber size="small" min={3} max={50} value={targetCategories} onChange={v => setTargetCategories(v ?? 15)} style={{ width: 65 }} />
                <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={consolidateLoading}
                  onClick={async () => {
                    setConsolidateLoading(true); setMapResult(null); setApplyResult(null)
                    try {
                      const r = await api.post('/jobs/meta-analysis/tag-consolidate', {
                        project_id: selectedProject, run_id: selectedRunId,
                        frequency: freqResult.frequency, target_categories: targetCategories,
                      })
                      setConsolidateResult(r.data); message.success(`${r.data.new_category_count} categories generated`)
                    } catch { message.error('Category generation failed') }
                    setConsolidateLoading(false)
                  }}>Step 2: Generate Categories</Button>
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

              {/* Step 3: Map Tags to Categories (async with progress) */}
              <Divider style={{ margin: '8px 0' }} />
              <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={mapLoading} disabled={mapResult?.state === 'done'}
                onClick={async () => {
                  setMapLoading(true); setApplyResult(null)
                  try {
                    await api.post('/jobs/meta-analysis/tag-map', {
                      project_id: selectedProject, run_id: selectedRunId,
                      frequency: freqResult.frequency, categories: consolidateResult.categories,
                    })
                    // Start polling for progress
                    if (mapPollRef.current) clearInterval(mapPollRef.current)
                    mapPollRef.current = setInterval(async () => {
                      try {
                        const p = await api.get(`/jobs/meta-analysis/tag-map-progress/${selectedRunId}`)
                        setMapResult(p.data)
                        if (p.data.state === 'done') {
                          clearInterval(mapPollRef.current)
                          mapPollRef.current = null
                          setMapLoading(false)
                          message.success(`Mapped ${(p.data.mappings || []).length} tags`)
                        }
                      } catch {
                        clearInterval(mapPollRef.current)
                        mapPollRef.current = null
                        setMapLoading(false)
                      }
                    }, 2000)
                  } catch {
                    message.error('Failed to start tag mapping')
                    setMapLoading(false)
                  }
                }}>Step 3: Map Tags → Categories</Button>

              {mapResult && mapResult.state === 'running' && (
                <div style={{ marginTop: 8 }}>
                  <Progress percent={mapResult.total ? Math.round((mapResult.done / mapResult.total) * 100) : 0}
                    size="small" status="active"
                    format={() => `${mapResult.done}/${mapResult.total} tags`} />
                </div>
              )}

              {mapResult && mapResult.state === 'done' && (
                <div style={{ marginTop: 8 }}>
                  <Text strong style={{ fontSize: 12 }}>Mappings ({(mapResult.mappings || []).length}):</Text>
                  <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 4, fontSize: 12, lineHeight: '20px' }}>
                    {(mapResult.mappings || []).map((m, i) => (
                      <div key={i}><Tag style={{ fontSize: 11 }}>{m.original}</Tag> → <Tag color="blue" style={{ fontSize: 11 }}>{m.new_category}</Tag></div>
                    ))}
                  </div>

                  {/* Step 4: Apply */}
                  <Divider style={{ margin: '8px 0' }} />
                  <Button size="small" type="primary" danger icon={<ThunderboltOutlined />} loading={applyLoading}
                    onClick={async () => {
                      setApplyLoading(true)
                      try {
                        const r = await api.post('/jobs/meta-analysis/tag-apply', {
                          project_id: selectedProject, run_id: selectedRunId,
                          mappings: mapResult.mappings,
                        })
                        setApplyResult(r.data); message.success(`Applied to ${r.data.rows_updated} rows`)
                      } catch { message.error('Apply failed') }
                      setApplyLoading(false)
                    }}>Step 4: Apply Mappings</Button>

                  {applyResult && (
                    <div style={{ marginTop: 8 }}>
                      <Tag color="green">{applyResult.rows_updated} rows updated</Tag>
                      <Tag>{applyResult.mappings_applied} mappings applied</Tag>
                      <Tag>{applyResult.total_rows} total rows checked</Tag>
                    </div>
                  )}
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

      {/* Keyword Cleanup — separate row */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Keyword / Phrase Cleanup {promptEditBtn('keyword_cleanup', 'system', 'Keyword Cleanup')}{lastRun('keyword_cleanup') && <div>{lastRun('keyword_cleanup')}</div>}</span>}
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={kwLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/keyword-cleanup', setKwLoading, setKwResult)}>Clean Keywords</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Uses LLM to identify and remove filler words, stop words, and noise from the TF-IDF keyword extraction.
            Removed terms get their TF-IDF score zeroed out (soft delete) so they no longer appear in top-words/phrases charts.
          </Paragraph>
          {kwResult && (
            <div style={{ marginTop: 8 }}>
              <div style={{ marginBottom: 8 }}>
                <Tag color="green">{(kwResult.words || []).filter(w => w.action === 'keep').length} words kept</Tag>
                <Tag color="red">{kwResult.removed_words || 0} words removed</Tag>
                <Tag color="green">{(kwResult.phrases || []).filter(p => p.action === 'keep').length} phrases kept</Tag>
                <Tag color="red">{kwResult.removed_phrases || 0} phrases removed</Tag>
                <Tag>{kwResult.removed_word_rows || 0} + {kwResult.removed_phrase_rows || 0} DB rows zeroed</Tag>
              </div>
              <div style={{ display: 'flex', gap: 16 }}>
                <div style={{ flex: 1 }}>
                  <Text strong style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Words</Text>
                  <div style={{ maxHeight: 250, overflow: 'auto', fontSize: 11, lineHeight: '18px' }}>
                    {(kwResult.words || []).map((w, i) => (
                      <div key={i} style={{ marginBottom: 2 }}>
                        <Tag color={w.action === 'keep' ? 'green' : 'red'} style={{ fontSize: 10 }}>{w.term}</Tag>
                        <Text type="secondary" style={{ fontSize: 10 }}>{w.reason}</Text>
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <Text strong style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Phrases</Text>
                  <div style={{ maxHeight: 250, overflow: 'auto', fontSize: 11, lineHeight: '18px' }}>
                    {(kwResult.phrases || []).map((p, i) => (
                      <div key={i} style={{ marginBottom: 2 }}>
                        <Tag color={p.action === 'keep' ? 'green' : 'red'} style={{ fontSize: 10 }}>{p.term}</Tag>
                        <Text type="secondary" style={{ fontSize: 10 }}>{p.reason}</Text>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              {kwResult.saved_as && <div style={{ marginTop: 6 }}><Tag color="green" style={{ fontSize: 10 }}>Saved: {kwResult.saved_as}</Tag></div>}
            </div>
          )}
        </Card>
      </div>

      {/* Sentiment Clustering — 3 methods */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Sentiment Clustering">
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {/* Method 1: Polarity (existing) */}
            <Card size="small" type="inner" title={<span>Polarity-Based {promptEditBtn('sentiment_cluster', 'stage1_system', 'Clustering Prompt')}{promptEditBtn('sentiment_cluster', 'stage2_system', 'Summary Prompt')}</span>} style={{ flex: 1, minWidth: 280 }}
              extra={<Space>
                <InputNumber size="small" min={50} max={1000} value={clusterMaxItems} onChange={v => setClusterMaxItems(v ?? 400)} style={{ width: 70 }} addonBefore="Max" />
                <Button type="primary" size="small" icon={<ThunderboltOutlined />}
                  loading={clusterLoading} disabled={!selectedRunId}
                  onClick={async () => {
                    if (!selectedRunId) { message.warning('Select a run first'); return }
                    setClusterLoading(true)
                    try {
                      const r = await api.post('/jobs/meta-analysis/sentiment-cluster', {
                        project_id: selectedProject, run_id: selectedRunId,
                        max_items: clusterMaxItems, model: metaModel, max_workers: metaWorkers,
                      }, { timeout: 300000 })
                      setClusterResult(r.data)
                      message.success('Polarity clustering complete')
                      fetchStatus(selectedRunId)
                    } catch { message.error('Clustering failed') }
                    finally { setClusterLoading(false) }
                  }}>Run</Button>
              </Space>}>
              <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 4 }}>
                Splits items into positive/negative, then LLM discovers thematic groups within each.
              </Paragraph>
              {clusterResult && <Tag color="green" style={{ fontSize: 10 }}>Done</Tag>}
            </Card>

            {/* Method 2: Tag-based */}
            <Card size="small" type="inner" title="Tag-Based" style={{ flex: 1, minWidth: 280 }}
              extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
                loading={clusterLoading} disabled={!selectedRunId}
                onClick={async () => {
                  if (!selectedRunId) { message.warning('Select a run first'); return }
                  setClusterLoading(true)
                  try {
                    await api.post('/jobs/meta-analysis/sentiment-cluster-tags', {
                      project_id: selectedProject, run_id: selectedRunId,
                      model: metaModel, max_workers: metaWorkers,
                    }, { timeout: 300000 })
                    message.success('Tag-based clustering complete')
                    fetchStatus(selectedRunId)
                  } catch { message.error('Tag clustering failed') }
                  finally { setClusterLoading(false) }
                }}>Run</Button>}>
              <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 4 }}>
                Groups by entity-sentiment tags (LLM consolidates near-duplicates), then computes avg sentiment per tag.
              </Paragraph>
            </Card>

            {/* Method 3: Discovery */}
            <Card size="small" type="inner" title="Discovery (Map-Refine)" style={{ flex: 1, minWidth: 280 }}
              extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
                loading={clusterLoading} disabled={!selectedRunId}
                onClick={async () => {
                  if (!selectedRunId) { message.warning('Select a run first'); return }
                  setClusterLoading(true)
                  try {
                    await api.post('/jobs/meta-analysis/sentiment-cluster-discovery', {
                      project_id: selectedProject, run_id: selectedRunId,
                      sample_size: 300, batch_size: 50,
                      model: metaModel, max_workers: metaWorkers,
                    }, { timeout: 600000 })
                    message.success('Discovery clustering complete')
                    fetchStatus(selectedRunId)
                  } catch { message.error('Discovery clustering failed') }
                  finally { setClusterLoading(false) }
                }}>Run</Button>}>
              <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 4 }}>
                Samples high-sentiment items and sequentially refines clusters across batches. Keeps representative quotes.
              </Paragraph>
            </Card>
          </div>
        </Card>
      </div>

      {/* Thread Content Index */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Thread Content Index"
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={indexLoading} disabled={!selectedProject}
            onClick={async () => {
              setIndexLoading(true)
              try {
                const r = await api.post('/jobs/meta-analysis/build-thread-index', {
                  project_id: selectedProject,
                }, { timeout: 120000 })
                setIndexStatus({ indexed: true, in_memory: true, persisted: true, threads_indexed: r.data.threads_indexed, last_built: new Date().toISOString() })
                message.success(`Indexed ${r.data.threads_indexed.toLocaleString()} threads (${r.data.files_scanned} files) in ${r.data.elapsed_seconds}s`)
              } catch { message.error('Index build failed') }
              finally { setIndexLoading(false) }
            }}>Build Index</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Builds a persistent URL lookup index from all scraped posts &amp; comments in staging.
            The index is saved to disk and auto-loaded on demand, so it survives server restarts.
          </Paragraph>
          {indexStatus && indexStatus.indexed && (
            <Space direction="vertical" size={4}>
              <Tag color="green" style={{ fontSize: 10 }}>
                {indexStatus.threads_indexed.toLocaleString()} threads indexed
                {indexStatus.last_built && ` · built ${new Date(indexStatus.last_built).toLocaleString()}`}
              </Tag>
              <Space size={8}>
                {indexStatus.persisted && <Tag color="blue" style={{ fontSize: 10 }}>Persisted to disk</Tag>}
                {indexStatus.in_memory && <Tag color="cyan" style={{ fontSize: 10 }}>In memory</Tag>}
                {indexStatus.persisted && !indexStatus.in_memory && <Tag color="default" style={{ fontSize: 10 }}>Will auto-load on first use</Tag>}
              </Space>
            </Space>
          )}
          {indexStatus && !indexStatus.indexed && (
            <Tag color="default" style={{ fontSize: 10 }}>Not built yet</Tag>
          )}
        </Card>
      </div>

      {/* Co-Mention Pair Comparison */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Semantic Sentiment Map"
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={semanticLoading} disabled={!selectedRunId}
            onClick={async () => {
              setSemanticLoading(true)
              try {
                const r = await api.post('/jobs/semantic-map/build-embeddings', {
                  project_id: selectedProject, run_id: selectedRunId,
                  min_abs_score: 0.5, include_comments: true, max_items: 5000,
                }, { timeout: 300000 })
                message.success(`Embedded ${r.data.items} items`)
                await api.post('/jobs/semantic-map/build-umap', { run_id: selectedRunId }, { timeout: 120000 })
                message.success('3D projection complete')
                setSemanticStatus({ has_embeddings: true, has_umap: true, n_items: r.data.items })
              } catch (e) { message.error(e.response?.data?.detail || 'Build failed') }
              finally { setSemanticLoading(false) }
            }}>Build Embeddings + 3D Projection</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Generates Ada text embeddings for entity sentiment items (evidence text), then runs PCA 3D projection.
            Results power the Semantic Map visualization tab. No LLM calls — uses the Ada embedding API.
          </Paragraph>
          {semanticStatus && (
            <Space style={{ marginTop: 8 }}>
              {semanticStatus.has_embeddings && <Tag color="green" style={{ fontSize: 10 }}>Embeddings: {semanticStatus.n_items} items</Tag>}
              {semanticStatus.has_umap && <Tag color="blue" style={{ fontSize: 10 }}>3D ready</Tag>}
              {!semanticStatus.has_embeddings && <Tag color="default" style={{ fontSize: 10 }}>Not built</Tag>}
            </Space>
          )}
        </Card>
      </div>

      {/* Co-Mention Pair Comparison */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Co-Mention Pair Comparison {promptEditBtn('comention_pairs', 'system', 'Co-Mention Pairs')}{lastRun('comention_pairs') && <div>{lastRun('comention_pairs')}</div>}</span>}
          extra={<Space>
            <Text type="secondary" style={{ fontSize: 11 }}>Max contexts:</Text>
            <InputNumber size="small" min={5} max={1000} value={pairMaxContexts} onChange={v => setPairMaxContexts(v ?? 400)} style={{ width: 65 }} />
            <Text type="secondary" style={{ fontSize: 11 }}>Min co-mentions:</Text>
            <InputNumber size="small" min={1} max={100} value={pairMinComentions} onChange={v => setPairMinComentions(v ?? 1)} style={{ width: 55 }} />
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={pairLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setPairLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/comention-pairs', {
                    project_id: selectedProject, run_id: selectedRunId,
                    max_contexts: pairMaxContexts, min_comentions: pairMinComentions,
                    target_only: pairTargetOnly, model: metaModel, max_workers: metaWorkers,
                  }, { timeout: 300000 })
                  setPairResult(r.data)
                  message.success(`Compared ${r.data.total_pairs} entity pairs`)
                  fetchStatus(selectedRunId)
                } catch { message.error('Pair comparison failed') }
                finally { setPairLoading(false) }
              }}>Compare Pairs</Button>
          </Space>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            For every entity pair that co-occurs in threads, generate an LLM comparison of how they are discussed together.
            When a pair has more contexts than the max, a random sample is used. Results include sentiment winner, key themes, and a comparative summary per pair.
          </Paragraph>
          <div style={{ marginTop: 8 }}>
            <Checkbox checked={pairTargetOnly} onChange={e => setPairTargetOnly(e.target.checked)}>
              <Text style={{ fontSize: 12 }}>Target entity only</Text>
            </Checkbox>
          </div>
          {pairResult && (
            <div style={{ marginTop: 8 }}>
              <Tag color="green" style={{ fontSize: 10 }}>
                {pairResult.saved_as ? `Saved: ${pairResult.saved_as}` : `${pairResult.total_pairs} pairs compared`}
              </Tag>
              <div style={{ marginTop: 8, maxHeight: 400, overflow: 'auto' }}>
                {(pairResult.pairs || []).map((p, i) => (
                  <Card key={i} size="small" style={{ marginBottom: 8, background: '#fafafa' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <Text strong>{p.entity_a} vs {p.entity_b}</Text>
                      <Space>
                        <Tag>{p.co_mention_count} co-mentions</Tag>
                        {p.sentiment_winner && p.sentiment_winner !== 'tie' && (
                          <Tag color="blue">Winner: {p.sentiment_winner}</Tag>
                        )}
                        {p.sentiment_winner === 'tie' && <Tag>Tie</Tag>}
                      </Space>
                    </div>
                    <div style={{ marginBottom: 4, fontSize: 12 }}>
                      <Tag color={p.a_avg_score < 0 ? 'red' : 'green'}>{p.entity_a}: {p.a_avg_score?.toFixed(2)}</Tag>
                      <Tag color={p.b_avg_score < 0 ? 'red' : 'green'}>{p.entity_b}: {p.b_avg_score?.toFixed(2)}</Tag>
                    </div>
                    <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{p.comparison}</Paragraph>
                    {p.key_themes?.length > 0 && (
                      <div>{p.key_themes.map((t, j) => <Tag key={j} style={{ fontSize: 10 }}>{t}</Tag>)}</div>
                    )}
                  </Card>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Dimension Name Consolidation (fix typos) */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Dimension Name Consolidation {lastRun('dimension_consolidation') && <div>{lastRun('dimension_consolidation')}</div>}</span>}
          extra={<Space>
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={dimConsolLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                const dims = dimCanonicalInput.split(',').map(s => s.trim()).filter(Boolean)
                if (!dims.length) { message.warning('Enter at least one canonical dimension name'); return }
                setDimConsolLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-consolidate', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, canonical_dimensions: dims,
                  }, { timeout: 120000 })
                  if (r.data?.error) { message.error(r.data.error); setDimConsolResult(null) }
                  else { setDimConsolResult(r.data); message.success(`Found ${r.data.found_dimensions} unique dims → ${r.data.canonical_dimensions?.length} canonical`) }
                } catch { message.error('Dimension consolidation failed') }
                finally { setDimConsolLoading(false) }
              }}>Analyze</Button>
            <Button size="small" disabled={!selectedRunId}
              onClick={async () => {
                try {
                  const r = await api.get(`/jobs/meta-analysis/dimension-consolidation-cache/${selectedRunId}`)
                  if (r.data?.mappings) { setDimConsolResult(r.data); message.success('Loaded cached mappings') }
                  else { message.info('No cached mappings found') }
                } catch { message.error('Failed to load cache') }
              }}>Load Cache</Button>
            <Button type="primary" size="small" danger
              loading={dimConsolApplyLoading}
              disabled={!dimConsolResult?.mappings?.length || !selectedRunId}
              onClick={async () => {
                setDimConsolApplyLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-apply', {
                    project_id: selectedProject, run_id: selectedRunId,
                    mappings: dimConsolResult.mappings,
                  }, { timeout: 120000 })
                  if (r.data?.error) { message.error(r.data.error) }
                  else { message.success(`Applied! ${r.data.rows_updated} rows updated, ${r.data.entries_mapped} entries mapped, ${r.data.entries_omitted} omitted`); fetchStatus(selectedRunId) }
                } catch { message.error('Apply failed') }
                finally { setDimConsolApplyLoading(false) }
              }}>Apply</Button>
          </Space>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Fix typos and map LLM-generated dimension names to your canonical names.
            Enter your dimension names below (comma-separated), then <b>Analyze</b> to preview mappings and <b>Apply</b> to write them.
          </Paragraph>
          <div style={{ marginBottom: 8 }}>
            <Text style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Canonical dimension names:</Text>
            <Input value={dimCanonicalInput} onChange={e => setDimCanonicalInput(e.target.value)}
              placeholder="e.g. Onboarding, Servicing, Retention and Value"
              style={{ fontSize: 12 }} />
          </div>
          {dimConsolResult?.mappings?.length > 0 && (
            <div style={{ marginTop: 8, maxHeight: 300, overflow: 'auto' }}>
              <table style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #d9d9d9' }}>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Original</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Count</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>→ Canonical</th>
                  </tr>
                </thead>
                <tbody>
                  {dimConsolResult.mappings
                    .sort((a, b) => (b.count || 0) - (a.count || 0))
                    .map((m, i) => (
                    <tr key={i} style={{ borderBottom: '1px solid #f0f0f0', background: m.canonical === 'OMIT' ? '#fff1f0' : (m.original !== m.canonical ? '#fffbe6' : '#f6ffed') }}>
                      <td style={{ padding: '3px 8px' }}>{m.original}</td>
                      <td style={{ padding: '3px 8px', color: '#999' }}>{m.count || 0}</td>
                      <td style={{ padding: '3px 8px', fontWeight: 600, color: m.canonical === 'OMIT' ? '#ff4d4f' : '#52c41a' }}>
                        {m.canonical}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ marginTop: 6, fontSize: 11, color: '#666' }}>
                <Tag color="green">{dimConsolResult.mappings.filter(m => m.canonical !== 'OMIT' && m.original === m.canonical).length} exact match</Tag>
                <Tag color="gold">{dimConsolResult.mappings.filter(m => m.canonical !== 'OMIT' && m.original !== m.canonical).length} corrected</Tag>
                <Tag color="red">{dimConsolResult.omitted || 0} omitted</Tag>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Dimension Cell Summaries + Tags (combined) */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Dimension Cell Analysis {promptEditBtn('dimension_cells', 'system', 'Cell Summaries')}{promptEditBtn('dimension_cell_tags', 'system', 'Cell Tags')}{(lastRun('dimension_cells') || lastRun('dimension_cell_tags')) && <div>{lastRun('dimension_cells') || lastRun('dimension_cell_tags')}</div>}</span>}
          extra={<Space>
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={dimCellLoading || dimTagsLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setDimCellLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-cells', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly,
                  }, { timeout: 300000 })
                  setDimCellResult(r.data)
                  message.success(`Generated ${r.data.total} cell summaries`)
                  fetchStatus(selectedRunId)
                } catch { message.error('Dimension cell analysis failed') }
                finally { setDimCellLoading(false) }
              }}>Summaries</Button>
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={dimTagsLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setDimTagsLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-cell-tags', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly,
                  }, { timeout: 300000 })
                  setDimTagsResult(r.data)
                  message.success(`Tagged ${r.data.total} cells`)
                  fetchStatus(selectedRunId)
                } catch { message.error('Dimension cell tagging failed') }
                finally { setDimTagsLoading(false) }
              }}>Tags</Button>
            <Button size="small" icon={<ThunderboltOutlined />}
              loading={dimCellLoading && dimTagsLoading} disabled={!selectedRunId || dimCellLoading || dimTagsLoading}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setDimCellLoading(true)
                setDimTagsLoading(true)
                try {
                  const r1 = await api.post('/jobs/meta-analysis/dimension-cells', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly,
                  }, { timeout: 300000 })
                  setDimCellResult(r1.data)
                  setDimCellLoading(false)
                  const r2 = await api.post('/jobs/meta-analysis/dimension-cell-tags', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly,
                  }, { timeout: 300000 })
                  setDimTagsResult(r2.data)
                  message.success('Summaries + tags generated')
                  fetchStatus(selectedRunId)
                } catch { message.error('Failed') }
                finally { setDimCellLoading(false); setDimTagsLoading(false) }
              }}>Both</Button>
          </Space>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Pre-generate AI summaries and topic tags for every dimension × entity cell (excluding irrelevant score=0 posts).
            Summaries appear in the Dimensions page drawer; tags appear as filterable facets.
          </Paragraph>
          <div style={{ marginTop: 8 }}>
            <Checkbox checked={dimCellTargetOnly} onChange={e => setDimCellTargetOnly(e.target.checked)}>
              <Text style={{ fontSize: 12 }}>Target entity only</Text>
            </Checkbox>
          </div>
          <Space style={{ marginTop: 8 }}>
            {dimCellResult && (
              <Tag color="green" style={{ fontSize: 10 }}>
                Summaries: {dimCellResult.saved_as ? `Saved` : `${dimCellResult.total} cells`}
              </Tag>
            )}
            {dimTagsResult && (
              <Tag color="green" style={{ fontSize: 10 }}>
                Tags: {dimTagsResult.saved_as ? `Saved` : `${dimTagsResult.total} cells`}
              </Tag>
            )}
          </Space>
        </Card>
      </div>

      {/* Batch Run */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Batch Run Meta-Analysis"
          extra={<Button type="primary" size="small" icon={<RocketOutlined />}
            loading={batchRunning} disabled={!selectedRunId || !batchSelected.length}
            onClick={runBatch}>Run Selected ({batchSelected.length})</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Select multiple meta-analyses to run sequentially. Each will use the current LLM model and worker settings.
          </Paragraph>
          <Checkbox.Group value={batchSelected} onChange={setBatchSelected}
            style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
            {BATCH_ITEMS.map(item => (
              <Checkbox key={item.key} value={item.key} disabled={batchRunning}>
                {item.label} {!item.hasLLM && <Tag style={{ fontSize: 10 }}>no LLM</Tag>}
              </Checkbox>
            ))}
          </Checkbox.Group>
          <div style={{ marginTop: 8 }}>
            <Button size="small" disabled={batchRunning}
              onClick={() => setBatchSelected(BATCH_ITEMS.map(b => b.key))}>Select All</Button>
            <Button size="small" style={{ marginLeft: 8 }} disabled={batchRunning}
              onClick={() => setBatchSelected([])}>Clear</Button>
          </div>
          <div style={{ marginTop: 8 }}>
            <Space>
              <Text type="secondary" style={{ fontSize: 11 }}>Heatmap entity scope:</Text>
              <Select size="small" style={{ width: 140 }} value={heatmapEntityScope} onChange={setHeatmapEntityScope}
                options={[
                  { value: 'all', label: 'All Entities' },
                  { value: 'target', label: 'Target Only' },
                ]} />
            </Space>
          </div>
          {batchProgress && (
            <div style={{ marginTop: 8 }}>
              <Progress percent={Math.round((batchProgress.completed / batchProgress.total) * 100)} size="small" />
              {batchProgress.current && <Text type="secondary" style={{ fontSize: 11 }}>Running: {batchProgress.current}</Text>}
            </div>
          )}
        </Card>
      </div>

      {/* Meta Prompt Edit Modal */}
      <Modal
        title={`Edit Prompt — ${metaPromptModal.label}`}
        open={metaPromptModal.open}
        onCancel={() => setMetaPromptModal({ open: false, metaType: '', slotKey: '', label: '' })}
        width={720}
        footer={[
          <Button key="reset" onClick={resetMetaPrompt} style={{ float: 'left' }}>
            Reset to Default
          </Button>,
          <Button key="cancel" onClick={() => setMetaPromptModal({ open: false, metaType: '', slotKey: '', label: '' })}>
            Cancel
          </Button>,
          <Button key="save" type="primary" onClick={saveMetaPrompt}>
            Save Prompt
          </Button>,
        ]}
      >
        <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
          This is the system prompt for this meta-analysis step. The user prompt (with data) is built automatically.
          Click "Reset to Default" to revert to the built-in prompt.
        </Paragraph>
        <Input.TextArea
          rows={8}
          value={metaPromptText}
          onChange={e => setMetaPromptText(e.target.value)}
          style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
        />
        {metaPromptModal.metaType && metaPrompts[metaPromptModal.metaType]?.prompts?.[metaPromptModal.slotKey] &&
          metaPromptText.trim() !== (metaPrompts[metaPromptModal.metaType]?.prompts?.[metaPromptModal.slotKey]?.default || '').trim() && (
          <Tag color="orange" style={{ marginTop: 8 }}>Modified from default</Tag>
        )}
      </Modal>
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
  const { projectId: contextProjectId, setProjectId: setContextProjectId, refreshRuns: refreshHeaderRuns, runId: contextRunId } = useOutletContext()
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
      ['pending', 'discovering', 'fetching', 'filtering', 'scraping', 'running', 'combining'].includes(j.status)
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
      children: <MetaAnalysisConfigTab selectedProject={selectedProject} contextProjectId={contextProjectId} contextRunId={contextRunId} />,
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
