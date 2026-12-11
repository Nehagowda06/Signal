import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronRight, Layers3, ShieldCheck, Sparkles } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Eyebrow } from '../components/UI';
import BrandLogo from '../components/BrandLogo';
import { supportedWorkflows } from '../config/marketingIntegrations';
import { useProjects } from '../context/AppContext';

export default function NewProject() {
  const navigate = useNavigate();
  const { createProject } = useProjects();
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const selectedWorkflow = useMemo(() => supportedWorkflows.find(item => item.id === workflowId), [workflowId]);
  const details = selectedWorkflow;

  const continueToWorkflow = event => {
    event.preventDefault();
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 60) {
      setError('Use a project name between 2 and 60 characters.');
      return;
    }
    setError('');
    setStep(2);
  };

  const create = async () => {
    if (!selectedWorkflow) return;
    setSaving(true);
    setError('');
    try {
      const project = await createProject({ name: name.trim(), workflowId, workflowLabel: selectedWorkflow.title });
      navigate(`/app/projects/${project.id}/setup`);
    } catch (cause) {
      setError(cause?.message || 'We could not create this project. Please try again.');
      setSaving(false);
    }
  };

  return <div className="project-creation-page">
    <div className="creation-topline"><Link to="/app/projects" className="back-link"><ArrowLeft size={14}/> All projects</Link><span>NEW PROJECT <i/> {String(step).padStart(2, '0')} / 03</span></div>
    <div className="creation-progress" aria-label={`Step ${step} of 3`}><span className={step >= 1 ? 'is-complete' : ''}/><span className={step >= 2 ? 'is-complete' : ''}/><span className={step >= 3 ? 'is-complete' : ''}/></div>

    {step === 1 ? <>
      <div className="creation-heading"><Eyebrow>START WITH THE BASICS</Eyebrow><h1>Give your project<br/><em>a name.</em></h1><p>This is the application you want Signal to monitor. You can change the name later.</p></div>
      <form className="creation-name-panel" onSubmit={continueToWorkflow}>
        <label htmlFor="project-name">Project name</label>
        <input id="project-name" autoFocus maxLength={60} value={name} onChange={event => { setName(event.target.value); setError(''); }} placeholder="e.g. Acme Commerce" aria-describedby="project-name-help project-name-error"/>
        <div className="creation-input-meta"><small id="project-name-help">Use a name you'll recognize in your project directory.</small><small>{name.trim().length}/60</small></div>
        {error && <p className="creation-error" id="project-name-error" role="alert">{error}</p>}
        <div className="creation-environments"><div className="creation-environment-icon"><Layers3 size={17}/></div><div><b>Two environments, created automatically</b><p>Every project starts with isolated Test and Live environments. You can configure them separately later.</p><div className="environment-preview-pills"><span><i/> Test</span><span><i/> Live</span></div></div><ShieldCheck size={17} className="creation-shield"/></div>
        <div className="creation-actions"><span>STEP 01 <b>PROJECT DETAILS</b></span><button className="button button-blue" type="submit" disabled={name.trim().length < 2}>Choose a workflow <ArrowRight size={15}/></button></div>
      </form>
    </> : step === 2 ? <>
      <div className="creation-heading workflow-choice-heading"><Eyebrow>CHOOSE YOUR SETUP</Eyebrow><h1>How was your app<br/><em>put together?</em></h1><p>Pick the stack closest to your application. We'll tailor the setup instructions to it. You can change this before creating the project.</p></div>
      <div className="workflow-choice-grid">{supportedWorkflows.map(workflow => <button type="button" key={workflow.id} className={`workflow-choice-card ${workflowId === workflow.id ? 'is-selected' : ''}`} onClick={() => { setWorkflowId(workflow.id); setError(''); }} aria-pressed={workflowId === workflow.id}>
        <div className="workflow-choice-card-top"><span>{workflow.number} / {workflow.phase.toUpperCase()}</span><span className="workflow-choice-radio">{workflowId === workflow.id && <Check size={12}/>}</span></div>
        <h2>{workflow.title}</h2><p>{workflow.description}</p>
        <div className="workflow-choice-builders"><small>COMMONLY BUILT WITH</small><div>{workflow.builders.map(builder => <span key={builder}>{builder}</span>)}</div></div>
        <div className="workflow-choice-logos">{workflow.logoKinds.map(kind => <span key={kind}><BrandLogo kind={kind}/></span>)}</div>
        <div className="workflow-choice-select">{workflowId === workflow.id ? 'Selected' : 'Select this workflow'} <ChevronRight size={14}/></div>
      </button>)}</div>
      {error && <p className="creation-error" role="alert">{error}</p>}
      <div className="creation-actions workflow-choice-actions"><button className="button button-secondary" type="button" onClick={() => setStep(1)}><ArrowLeft size={14}/> Back</button><button className="button button-blue" type="button" disabled={!workflowId} onClick={() => setStep(3)}>Review setup <ArrowRight size={15}/></button></div>
    </> : null}

    {step === 3 && selectedWorkflow && <div className="workflow-review-overlay"><section className="workflow-review-card" aria-labelledby="workflow-review-title">
      <div className="workflow-review-top"><span><Sparkles size={14}/> SETUP SUMMARY</span><button type="button" onClick={() => setStep(2)} aria-label="Close review">×</button></div>
      <Eyebrow>PROJECT / {name.trim().toUpperCase()}</Eyebrow><h2 id="workflow-review-title">{selectedWorkflow.title}</h2><p>{details.setupSummary}</p>
      <div className="workflow-review-list"><b>WHAT THIS SETUP COVERS</b>{details.setupIncludes.map(item => <span key={item}><CheckCircle2 size={15}/>{item}</span>)}</div>
      <div className="workflow-review-note"><ShieldCheck size={16}/><span><b>Test and Live stay separate.</b><small>Signal creates both environments with this project. Provider credentials are not collected in this step.</small></span></div>
      <p className="workflow-review-next">{details.setupNext}</p>
      {error && <p className="creation-error" role="alert">{error}</p>}
      <div className="workflow-review-actions"><button className="button button-secondary" type="button" onClick={() => setStep(2)}>Change workflow</button><button className="button button-blue" type="button" disabled={saving} onClick={create}>{saving ? 'Creating…' : 'Create project'} <ArrowRight size={15}/></button></div>
    </section></div>}
  </div>;
}
