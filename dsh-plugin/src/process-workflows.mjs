import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withDefaultAssociation } from './workbench-sessions.mjs';
import { redact } from './dpapi.mjs';
import { findMacPython } from './macos.mjs';
import { processHttp } from './process-http.mjs';
import offers from './processes/offer/runner.cjs';
import offerEngine from './processes/offer/engine.cjs';
import certs from './processes/cert/runner.cjs';
import certEngine from './processes/cert/engine.cjs';
import project from './processes/declare/project.cjs';
import applicant from './processes/declare/mms/test-record.cjs';
import wordExport from './processes/declare/export.cjs';
import { id } from './processes/identity.cjs';

const definitions = {
  'offer.import': {
    runner: offers,
    engine: offerEngine,
    extra: ['extract', 'check', 'report', 'reconcile'],
    example: {
      branchType: 2,
      membership: 'match',
      action: 'import',
      rows: [{ values: { 姓名: '', 手机号码: '', 任职机构: '', 任职职务: '' } }],
    },
    guide:
      'branchType 1 分会、2 专委会、4 服务中心。membership 为 match 匹配个人会籍或 none 非会员。action 为 import 时缺失个人随任职创建，link 仅给已有任职关联会籍。支持 columns、memberIds 和 emptySubforms。',
  },
  'cert.update_images': {
    runner: certs,
    engine: certEngine,
    extra: ['extract', 'report', 'reconcile'],
    example: {
      target: { certId: '模板编号' },
      mode: 'cert-image',
      rows: [{ certNo: '文本编号', imageUrl: '完整图片地址' }],
    },
    guide:
      'mode 必选 cert-image 证书图片、cert-photo 证书里的证件照或 person-photo 关联个人免冠寸照。证书多图用 imageUrls 和 imageMode=replace 或 append。默认未匹配即阻止，可指定 onUnmatched=skip 或 skipCertNos。',
  },
  'declaration.project': {
    extra: ['preflight', 'inspect', 'repair-tips', 'normalize-package', 'verify-export'],
    example: {
      version: 1,
      project: {
        title: '',
        subject: 3,
        publishTime: 'YYYY-MM-DD HH:mm:ss',
        endTime: 'YYYY-MM-DD HH:mm:ss',
        introduction: { file: '介绍.html' },
      },
      pages: [{ key: 'main', name: '项目', role: 'project', fields: [{ key: 'title', name: '名称', type: 'input' }] }],
      templates: [],
    },
    guide:
      'subject 1 对应 team、2 talent、3 project。重复页用 repeat，subForm 用 repeat 和 columns。模板含 key、kind(main/page)、page(分页)、name、file、slots。slots 每项含 part、paragraph(从0起)、expectedText、text，标记用 {{field:key}}、{{rich:key}}、{{column:key}}、{{page:key}}。支持 category 和 signoff。默认下线。inspect 查看 Word 段落，preflight 校验模板，申请人答卷另用 declaration.test。',
  },
  'declaration.test': {
    extra: ['inspect', 'scaffold', 'reconcile'],
    service: 'mms',
    example: {
      target: { declarationId: '项目编号', userId: '申请人编号' },
      mode: 'draft',
      testOnly: true,
      rowsByPage: {},
    },
    guide:
      '先用 scaffold 按实时表单生成虚构输入，检查覆盖报告后以生成文件为 inputFile 预览。mode=draft 保存草稿，submit 正式提交虚构测试答卷。signoff 仅用于明确选择的未签章测试附件。',
  },
  'declaration.export': {
    extra: [],
    example: {
      declarationId: '项目编号',
      recordId: '答卷编号',
      templateId: '模板编号',
      expectedText: ['需验收的文字'],
    },
    guide: '为已提交答卷生成 Word 并下载验收。resume 复用已取得的导出响应，不重复生成。',
  },
};
const scriptDir = fileURLToPath(new URL('./processes/', import.meta.url));
let interpreter;
function documentPython() {
  if (process.platform === 'darwin') return interpreter ??= findMacPython();
  return process.platform === 'win32' ? 'python' : 'python3';
}
const digest = (data) => createHash('sha256').update(data).digest('hex');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 });
// C6: extract all token and cookie secrets from an active session for redaction.
const sessionSecrets = (session) =>
  [session?.token, session?.zToken, ...(session?.cookies || []).map((c) => c?.value)].filter(Boolean);
function localScript(script, args, { allowExit1 = false } = {}) {
  const result = spawnSync(documentPython(), ['-B', '-X', 'utf8', path.join(scriptDir, script), ...args], {
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw Error('读取表格和 Word 需要 Python 3。' + result.error.code);
  if (result.status !== 0 && !(allowExit1 && result.status === 1))
    throw Error(result.stderr.trim().split('\n').at(-1) || '文档未通过核验。');
  return result;
}
function extract(params, dir) {
  if (typeof params.rosterPath !== 'string' || !params.rosterPath.trim())
    throw Error('需要 rosterPath（XLSX 或 CSV 文件路径）。');
  const out = path.join(dir, 'roster.json');
  const args = ['--file', path.resolve(params.rosterPath), '--out', out];
  if (params.sheet) args.push('--sheet', String(params.sheet));
  if (params.headerRow != null) args.push('--header-row', String(params.headerRow));
  localScript('read_roster.py', args);
  return { out, ...read(out) };
}
// C1, C5: preserve normalized output hash and structured verify-export diagnostics.
function documentStage(stage, p, dir) {
  if (typeof p.inputFile !== 'string' || !p.inputFile.trim()) throw Error('需要 inputFile（DOCX 文件路径）。');
  const out = path.join(dir, stage === 'normalize-package' ? 'normalized.docx' : 'inspection.json');
  const file = path.resolve(p.inputFile);
  const sourceSha256 = digest(fs.readFileSync(file));
  const args = [stage, file, '--output', out];
  if (stage !== 'inspect') {
    const spec = path.join(dir, 'spec.json');
    save(spec, { ...(p.spec || {}), sourceSha256 });
    args.push('--spec', spec);
  }
  const proc = localScript('declare/docx_slots.py', args, { allowExit1: stage === 'verify-export' });
  if (stage === 'normalize-package') {
    return {
      out,
      sha256: digest(fs.readFileSync(out)),
      sourceSha256,
      layoutVerified: false,
    };
  }
  if (stage === 'verify-export') {
    if (!fs.existsSync(out)) throw Error(proc.stderr.trim().split('\n').at(-1) || '文档未通过核验。');
    const report = read(out);
    return {
      out,
      sha256: sourceSha256,
      passed: report.passed === true,
      wordTextVerified: report.passed === true,
      unresolvedMarkers: report.unresolvedMarkers || [],
      missingExpectedText: report.missingExpectedText || [],
      checkedExpectedText: report.checkedExpectedText || 0,
      embeddedDocxChecked: report.embeddedDocxChecked || 0,
      unsupportedAltChunks: report.unsupportedAltChunks || [],
      layoutVerified: false,
    };
  }
  const inspected = read(out);
  return {
    out,
    sha256: sourceSha256,
    parts: (inspected.parts || []).map((part) => ({
      part: part.part,
      paragraphs: part.paragraphs.length,
      complexParagraphs: part.complexParagraphs,
    })),
    packageCheck: inspected.packageCheck,
    layoutVerified: false,
  };
}

// C4
function selectTarget(p, plan, service, defaultAssociation) {
  const keys =
    service === 'mms'
      ? ['shId', 'userId', 'memberId', 'offerId', 'companyId', 'level']
      : ['shId', 'branchId', 'adminId'];
  const target = { service };
  for (const key of keys) {
    const values = [p[key], plan.target?.[key]].filter((x) => x != null && x !== '').map((x) => id(x, key));
    if (new Set(values).size > 1) throw Error('计划与所选身份不一致 ' + key);
    if (values.length) target[key] = values[0];
  }
  const chamber = plan.target?.chamberName;
  if (p.chamber && chamber && p.chamber !== chamber) throw Error('计划与指定的协会名称不一致。');
  target.chamber = p.chamber || chamber;
  const scoped = withDefaultAssociation(target, defaultAssociation);
  if (!scoped.shId && !scoped.chamber) throw Error('请选择协会或指定 shId。');
  return scoped;
}
function loadPlan(p, kind) {
  if (p.inputFile && p.plan) throw Error('plan 和 inputFile 只能选一个。');
  const plan = p.inputFile ? read(p.inputFile) : structuredClone(p.plan || {});
  if (JSON.stringify(plan) !== JSON.stringify(redact(plan))) throw Error('业务计划不得包含凭证，请用插件保存的身份。');
  const base = p.inputFile ? path.dirname(path.resolve(p.inputFile)) : process.cwd();
  if (plan.templates !== undefined && !Array.isArray(plan.templates)) throw Error('templates 必须是数组。');
  if (plan.uploads !== undefined && (!plan.uploads || typeof plan.uploads !== 'object' || Array.isArray(plan.uploads)))
    throw Error('uploads 必须是对象。');
  for (const item of [plan.project?.introduction, ...(plan.templates || []), ...Object.values(plan.uploads || {})]) {
    if (!item) continue;
    if (typeof item !== 'object' || typeof item.file !== 'string' || !item.file.trim())
      throw Error('计划中的文件项必须包含字符串 file 路径。');
    item.file = path.resolve(base, item.file);
    if (kind === 'declaration.project') item.sha256 ??= digest(fs.readFileSync(item.file));
  }
  for (const key of ['projectRun', 'projectPlan', 'rosterFile'])
    if (plan[key]) plan[key] = path.resolve(base, plan[key]);
  if (kind === 'declaration.project') {
    const intro = plan.project?.introduction?.file;
    if (!intro || !/[.](?:html?|txt)$/i.test(intro)) throw Error('申报介绍需要 HTML 或 TXT 文件。');
    if (plan.templates?.some((t) => !/[.]docx$/i.test(t.file))) throw Error('申报模板需要 DOCX 文件。');
  }
  if (kind === 'declaration.export') {
    for (const k of ['declarationId', 'recordId', 'templateId']) plan[k] = id(plan[k], k);
    if (
      !Array.isArray(plan.expectedText) ||
      !plan.expectedText.length ||
      plan.expectedText.some((v) => typeof v !== 'string' || !v)
    )
      throw Error('需要 expectedText 文字核验清单。');
  }
  return plan;
}
function rosterSummary(def, r) {
  const { newPersons, issues = [], ...summary } = def.runner.summary(r);
  const blocked = (r.plan?.rows || [])
    .filter((x) => x.stage === 'blocked')
    .map((x) => ({ row: x.row, message: x.reason }));
  const operations = {};
  for (const x of r.plan?.rows || []) if (x.operation) operations[x.operation] = (operations[x.operation] || 0) + 1;
  return { ...summary, operations, issues: [...issues, ...blocked].slice(0, 15), verified: r.status === 'complete' };
}
async function previewRoster(def, p, plan, dir, runDir, deps, stage) {
  let source;
  if (p.rosterPath || plan.rosterFile) {
    if (plan.rows || (p.rosterPath && plan.rosterFile)) throw Error('请只提供一种名单来源。');
    const roster = p.rosterPath ? extract(p, dir) : read(plan.rosterFile);
    source = roster.source;
    if (!source || digest(fs.readFileSync(source.file)) !== source.sha256) throw Error('源名单发生变化，请重新提取。');
    plan.rows = roster.rows;
    delete plan.rosterFile;
  }
  const config = def.engine.normalize(plan);
  if (stage === 'check') {
    const rows = await offerEngine.lookup(config, deps.request);
    const out = path.join(dir, 'check.json');
    save(out, rows);
    return {
      out,
      rows: rows.length,
      exactPersons: rows.filter((r) => r.personCount === 1).length,
      missingPersons: rows.filter((r) => !r.personCount).length,
      issues: rows.filter((r) => r.issues.length).length,
    };
  }
  const r = await def.runner.preview(config, source, deps.session, deps.request, runDir, {
    checkImage: (url) => certEngine.imageCheck(url, deps.fetcher),
  });
  return rosterSummary(def, r);
}
function approvalText(kind, plan, preview) {
  switch (kind) {
    case 'offer.import':
      return (
        '任职名单 ' +
        preview.rows +
        ' 行，新增 ' +
        (preview.operations.create || 0) +
        ' 条，关联 ' +
        (preview.operations.link || 0) +
        ' 条，预计新增个人 ' +
        preview.plannedNewPersons +
        ' 名。机构 ' +
        [...new Set(plan.rows.map((x) => x.values[plan.columns?.branch || '任职机构']))].join('、')
      );
    case 'cert.update_images':
      return (
        '模板 ' +
        plan.target.certId +
        '，' +
        { 'cert-image': '证书图片', 'cert-photo': '证书内证件照', 'person-photo': '关联个人资料免冠寸照' }[plan.mode] +
        '，' +
        (plan.imageMode === 'append' ? '追加' : '替换') +
        ' ' +
        (preview.stages.planned || 0) +
        ' 条。'
      );
    case 'declaration.project':
      return (
        '创建并配置申报「' +
        plan.project.title +
        '」，' +
        preview.pages +
        ' 页，' +
        preview.templates +
        ' 份模板，' +
        (preview.publishStatus ? '发布上线' : '保持下线') +
        '。'
      );
    case 'declaration.test':
      return (
        '申报 ' +
        plan.target.declarationId +
        '，' +
        (plan.mode === 'draft' ? '保存虚构答卷草稿' : '正式提交虚构测试答卷') +
        (plan.signoff ? '，并上传未签章的测试附件' : '') +
        '。'
      );
    case 'declaration.export':
      return '生成申报 ' + plan.declarationId + ' 的 Word，答卷 ' + plan.recordId + '，模板 ' + plan.templateId + '。';
  }
}

// C4, C5
export function createProcessWorkflows(services) {
  const key = (name) => name.replace(/^workflow\./, '');
  async function run(name, p, host) {
    const kind = key(name),
      def = definitions[kind],
      service = def.service || 'admin';
    const stage = p.stage ?? 'preview',
      writing = ['apply', 'resume'].includes(stage);
    const stages = [
      'preview',
      'apply',
      'status',
      'resume',
      ...(kind === 'declaration.export' ? [] : ['verify']),
      ...def.extra,
    ];
    if (stage === 'help' || !Object.keys(p).length)
      return {
        ok: true,
        stages,
        example: { stage: 'preview', shId: '协会编号', plan: def.example },
        guide: def.guide,
        input:
          'plan 或 inputFile（业务 JSON）。' +
          (def.runner ? '可用 rosterPath 直接读取 XLSX/CSV，选填 sheet 和 headerRow。' : '') +
          '后续传 runId。apply 和 resume 需要 submit:true。',
      };
    if (!stages.includes(stage)) throw Error('不支持该阶段。可选 ' + stages.join('、'));
    if (writing !== (p.submit === true)) throw Error('仅 apply、resume 阶段允许写入，须明确 submit:true。');
    const existing = ['status', 'resume', 'apply', 'verify', 'reconcile', 'report', 'repair-tips'].includes(stage);
    if (existing && (!/^[a-f0-9-]{36}$/.test(p.runId || '') || p.plan || p.inputFile || p.rosterPath))
      throw Error('请只用原预览 runId 继续，不能替换计划。');
    if (!existing && p.runId != null) throw Error('新预览不能覆盖原任务。');
    const runId = existing ? p.runId : randomUUID();
    const dir = path.join(services.ledger.stateDir, 'processes', runId),
      runDir = path.join(dir, 'execution');
    const file = path.join(dir, 'plan.json'),
      meta = path.join(dir, 'preview.json'),
      report = path.join(runDir, 'report.json');
    if (!existing) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let activeCtx = null;
    const result = (value) =>
      redact(
        JSON.parse(
          JSON.stringify({
            ok:
              value.ready !== false &&
              value.passed !== false &&
              !['blocked', 'stopped', 'uncertain', 'needs-attention', 'attention'].includes(value.status),
            runId,
            runDir: dir,
            stage,
            ...value,
          }),
        ),
        sessionSecrets(activeCtx?.session),
      );
    if (stage === 'extract') {
      const { out, rows, source } = extract(p, dir);
      return result({ out, source, rows: rows.length, columns: Object.keys(rows[0]?.values || {}) });
    }
    if (kind === 'declaration.project' && ['inspect', 'normalize-package', 'verify-export'].includes(stage))
      return result(documentStage(stage, p, dir));
    const prior = existing ? read(meta) : null;
    if (prior && (prior.kind !== kind || digest(fs.readFileSync(file)) !== prior.digest))
      throw Error('原任务与流程不符或计划已变化。');
    const plan = existing ? read(file) : loadPlan(p, kind);
    const bound = path.join(dir, 'identity.json');
    const target = selectTarget(
      p,
      existing && fs.existsSync(bound) ? { target: read(bound) } : plan,
      service,
      host.defaultAssociation,
    );
    if (stage === 'status' || stage === 'report') {
      if (def.runner) {
        const r = read(report),
          summary = rosterSummary(def, r);
        if (stage === 'report') {
          const out = path.join(dir, 'result-' + randomUUID() + '.csv');
          const newPersonsOut = def.runner.reportCsv(r, out);
          return result({ ...summary, out, newPersonsOut });
        }
        return result(summary);
      }
      if (kind === 'declaration.test') return result(await applicant.execute({ mode: 'status', runDir }));
      if (kind === 'declaration.export') {
        const response = path.join(runDir, 'export-response.json');
        return result({
          generated: fs.existsSync(response) && typeof read(response).data === 'string',
          downloaded: fs.existsSync(path.join(runDir, 'export.docx')),
        });
      }
      const state = path.join(runDir, 'project-state.json');
      if (!fs.existsSync(state)) return result(prior.preview);
      const r = read(state);
      return result({ status: r.status, id: r.runtime.project?.id, stages: r.stages, error: r.error });
    }
    // C2, C4: resolve association locally whenever chamber is provided so conflicts are confirmed and names are canonicalized before preview.
    const offline = !existing && ['declaration.project', 'declaration.export'].includes(kind) && Boolean(target.shId) && !target.chamber;
    const ctx = offline
      ? null
      : await services.http.resolveConfirmedContext(target, host.chooseAssociation, host.defaultAssociation);
    activeCtx = ctx;
    const selected = ctx?.target || target;
    const pinned = Object.fromEntries(
      Object.entries(selected).filter(([k]) =>
        ['shId', 'branchId', 'adminId', 'userId', 'memberId', 'offerId', 'companyId', 'level', 'chamberName'].includes(
          k,
        ),
      ),
    );
    if (target.shId && target.shId !== String(selected.shId))
      throw Error('确认的协会与计划编号不一致，请按确认结果重新预览。');
    if (existing) {
      for (const k of Object.keys(pinned)) {
        if (plan.target[k] == null) continue;
        // C2, C4: MMS session files may omit chamberName; identity keys remain strictly verified.
        if (k === 'chamberName' && service === 'mms' && (!pinned.chamberName || !plan.target.chamberName)) continue;
        if (String(pinned[k]) !== String(plan.target[k])) throw Error('预览身份不一致 ' + k);
      }
    } else {
      plan.target = { ...plan.target, ...pinned };
    }
    if (kind === 'declaration.project' && stage === 'apply' && fs.existsSync(path.join(runDir, 'project-state.json')))
      throw Error('申报已开始，先核对 status，再使用原 runId 继续。');
    if (writing && !prior.preview.ready) throw Error('预览尚未就绪。');

    let deps = {};
    try {
      if (ctx && (existing || def.runner || service === 'mms'))
        deps = await processHttp(services, ctx, {
          name: 'workflow.' + kind,
          runDir,
          signal: host.signal,
          requestApproval: host.requestApproval,
          summary: writing ? approvalText(kind, plan, prior.preview) : null,
        });
      if (existing && ctx && writing) {
        const lock = path.join(dir, 'identity.json');
        if (!fs.existsSync(lock)) save(lock, deps.session);
        if (JSON.stringify(read(lock)) !== JSON.stringify(deps.session)) throw Error('执行身份与原任务不一致。');
      }
      if (existing && digest(fs.readFileSync(file)) !== prior.digest) throw Error('确认期间计划已改变。');
      if (!existing) {
        let preview;
        if (def.runner) preview = await previewRoster(def, p, plan, dir, runDir, deps, stage);
        save(file, plan);
        let jobHash;
        if (kind === 'declaration.project') {
          preview = await project.execute({ planFile: file, runDir, mode: stage,
            python: stage === 'preflight' && plan.templates?.length ? documentPython() : undefined });
          preview.ready = preview.ready ?? true;
        } else if (kind === 'declaration.test') {
          preview = await applicant.execute(
            {
              mode: stage,
              inputFile: file,
              out: path.join(dir, stage === 'preview' ? 'preview-answer.json' : stage + '.json'),
            },
            deps,
          );
          if (stage === 'preview') jobHash = applicant.loadInput(file).jobHash;
        } else if (kind === 'declaration.export') {
          preview = {
            ready: true,
            declarationId: plan.declarationId,
            recordId: plan.recordId,
            templateId: plan.templateId,
            writing: false,
          };
        }
        if (['preview', 'preflight'].includes(stage))
          save(meta, { kind, preview, digest: digest(fs.readFileSync(file)), jobHash });
        return result({ ...preview, writing: false, identity: pinned, planFile: file });
      }
      const common = {
        runDir,
        mode: stage,
        submit: writing,
        recoverLock: stage === 'resume' || stage === 'verify' || stage === 'reconcile',
      };
      if (def.runner) {
        const lock = path.join(runDir, '.lock');
        if (common.recoverLock && fs.existsSync(lock)) {
          const { pid } = read(lock);
          if (Number.isSafeInteger(pid) && pid > 0) {
            try {
              process.kill(pid, 0);
            } catch (err) {
              if (err.code === 'ESRCH') fs.unlinkSync(lock);
            }
          }
        }
        const r = await def.runner.execute(runDir, deps.session, deps.request, {
          readOnly: !writing,
          resume: stage === 'resume',
        });
        return result({ ...rosterSummary(def, r), ok: r.status === 'complete', report });
      }
      if (kind === 'declaration.project') {
        let repairFile;
        if (stage === 'repair-tips') {
          if (!p.repair) throw Error('需要 repair={key,tip,fullTips}。仅可登记已明确返回 534 的提示修复。');
          repairFile = path.join(dir, 'repair-' + randomUUID() + '.json');
          save(repairFile, p.repair);
        }
        const r = await project.execute({
          ...common,
          repairFile,
          planFile: file,
          python: plan.templates?.length && stage !== 'verify' ? documentPython() : undefined,
          session: deps.session,
          deps,
          retryUploadAuthorization: p.retryUploadAuthorization === true,
        });
        if (stage === 'repair-tips') return result(r);
        if (r.checks)
          return result({
            passed: r.passed,
            id: r.id,
            checks: r.checks.length,
            failed: r.checks.filter((x) => !x.passed).slice(0, 10),
            report: path.join(runDir, 'project-verification.json'),
          });
        return result({ ...r, projectRun: runDir, projectPlan: file });
      }
      if (kind === 'declaration.test') {
        if (applicant.loadInput(file).jobHash !== prior.jobHash) throw Error('测试答卷或附件发生变化。');
        deps.previewSchema = read(path.join(dir, 'preview-answer.json')).schema;
        return result(await applicant.execute({ ...common, inputFile: file, recordId: p.recordId }, deps));
      }
      return result(
        await wordExport.execute(
          {
            ...common,
            shId: plan.target.shId,
            declarationId: plan.declarationId,
            recordId: plan.recordId,
            templateId: plan.templateId,
            specFile: file,
            python: documentPython(),
            resume: stage === 'resume',
          },
          deps,
        ),
      );
    } catch (error) {
      error.message = redact(error.message, sessionSecrets(ctx?.session));
      if (existing) error.message += '（保留原 runId ' + runId + '，先查 status，不要重发。）';
      throw error;
    }
  }
  return { has: (name) => Object.hasOwn(definitions, key(name)), run };
}
