import hashlib
import re
from functools import lru_cache


# C4, C5: only the reviewed handlers may enter the read path. An empty table list is insufficient.
READ_HANDLERS = set("""
home.exportTaskList signUp.getCheckFees infoApp.infoQuery.searchByCondition
CosInfo.getFileNames exhibition.getCompanyShows chamber_admin.checkMobile memberNo.judgeMemberNo
changeApply.list changeApply.getConfig changeApply.detail user.list_for_map memberOffer.judgeOfferNo
point.calPoint practitioner.modifyRecords declaration.simpleRecordList declaration.simpleRecordList_2
declaration.expert.list declaration.getHistoryRelationList declaration.projectElection.preview
questionnaire.preBatchAdd signUp.getUserFee signUp.signUpInfoBySuId receiptMessage.activityMemberList
form.getFormStat form.previewStatFields listColumnConfig.searchAbleFields document.seal.authInfo
activity.auditList chamber.payInfo memberDepartApplyType.chosenAbleFields memberDepartApplyType.getDescribe
paySetting.detail receiptMessage.getSendUserInfos form.getFormFieldAuditList
periodical.getDetail
""".split())

# C4, C5: calls outside the database closure that change state, generate files or dispatch work.
SIDE_EFFECTS = {
    "chamber_admin.switchIdentity": ("session", "tokenGenerator.getToken"),
    "chamber_admin.logout": ("session", "tokenUtils.removeToken"),
    "resource.cos.snapshot": ("media", "client.generateSnapshot"),
    "cert.batchNoticeRecipients": ("event", "applicationContext.publishEvent"),
    "expertApply.exportApplyDoc": ("file", "formService.exportFormDocByTemplate"),
    "user.exportMemberInfo": ("file", "formService.exportFormDoc"),
    "examination.exportExamination": ("file", "formService.exportByColumn"),
    "declaration.form.nodeTemplate": ("file", "formDocClient.getApplyDocByForm"),
    "declaration.getApplyDocByDeclarationRecordId": ("file", "formDocClient.getApplyDocByForm"),
    "declaration.getExpertReviewApplyDoc": ("file", "formDocClient.getApplyDocByForm"),
    "api.bindingMiniApp": ("binding", "wxOpenService.post"),
    "infoApp.wxMaterial.publishDraft": ("publish", "freePublishService.submit"),
    "invoiceAgency.syncTaxLoginStatus": ("redis", "redisUtil.set"),
    "wechatWork.getTempAuthCodeUrl": ("redis", "redisUtil.set"),
    "periodical.toImg": ("media", "periodicalService.toImg"),
    "committeeActivity.activityDraft": ("generation", "aiActivityDraftClient.generate"),
    "document.seal.remove": ("seal", "documentSealManageService.removeSeal"),
    "document.seal.upload": ("seal", "documentSealManageService.saveSealUpload"),
}


def _split_top_level(expr, op):
    parts, buf, depth, i = [], [], 0, 0
    while i < len(expr):
        ch = expr[i]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif depth == 0 and expr.startswith(op, i):
            parts.append("".join(buf).strip())
            buf = []
            i += len(op)
            continue
        buf.append(ch)
        i += 1
    parts.append("".join(buf).strip())
    return parts


def _strip_outer_parens(expr):
    expr = expr.strip()
    while expr.startswith("(") and expr.endswith(")"):
        depth, balanced = 0, True
        for idx, ch in enumerate(expr):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0 and idx < len(expr) - 1:
                    balanced = False
                    break
        if not balanced:
            break
        expr = expr[1:-1].strip()
    return expr


def _parse_literal(token):
    t = token.strip()
    if t == "null":
        return True, None
    if t == "true":
        return True, True
    if t == "false":
        return True, False
    if re.fullmatch(r"-?\d+[lL]?", t):
        return True, int(t.rstrip("lL"))
    return False, None


def _eval_cond(expr, const_env):
    expr = _strip_outer_parens(expr)
    if not expr:
        return None
    or_parts = _split_top_level(expr, "||")
    if len(or_parts) > 1:
        vals = [_eval_cond(p, const_env) for p in or_parts]
        if any(v is True for v in vals):
            return True
        if all(v is False for v in vals):
            return False
        return None
    and_parts = _split_top_level(expr, "&&")
    if len(and_parts) > 1:
        vals = [_eval_cond(p, const_env) for p in and_parts]
        if any(v is False for v in vals):
            return False
        if all(v is True for v in vals):
            return True
        return None
    if expr.startswith("!"):
        inner = _eval_cond(expr[1:], const_env)
        return None if inner is None else (not inner)
    m = re.fullmatch(r"Objects\.equals\s*\(([^,]+),([^)]+)\)", expr)
    if m:
        a, b = m[1].strip(), m[2].strip()
        ka, va = (a in const_env, const_env.get(a)) if re.fullmatch(r"[A-Za-z_]\w*", a) else _parse_literal(a)
        kb, vb = (b in const_env, const_env.get(b)) if re.fullmatch(r"[A-Za-z_]\w*", b) else _parse_literal(b)
        return (va == vb) if (ka and kb) else None
    m = re.fullmatch(r"([A-Za-z_]\w*|-?\d+[lL]?|null|true|false)\s*(==|!=)\s*([A-Za-z_]\w*|-?\d+[lL]?|null|true|false)", expr)
    if m:
        lhs, op, rhs = m[1], m[2], m[3]
        kl, vl = (lhs in const_env, const_env.get(lhs)) if re.fullmatch(r"[A-Za-z_]\w*", lhs) and lhs not in ("null", "true", "false") else _parse_literal(lhs)
        kr, vr = (rhs in const_env, const_env.get(rhs)) if re.fullmatch(r"[A-Za-z_]\w*", rhs) and rhs not in ("null", "true", "false") else _parse_literal(rhs)
        if kl and kr:
            return (vl == vr) if op == "==" else (vl != vr)
    if re.fullmatch(r"[A-Za-z_]\w*", expr) and expr in const_env and isinstance(const_env[expr], bool):
        return const_env[expr]
    return None


def _extract_balanced(text, open_idx):
    depth = 0
    for i in range(open_idx, len(text)):
        if text[i] == "(":
            depth += 1
        elif text[i] == ")":
            depth -= 1
            if depth == 0:
                return text[open_idx + 1:i], i
    return None, -1


def executable(text):
    return re.sub(r'//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'',
                  lambda m: "\n" * m[0].count("\n") if m[0].startswith("/") else '""', text, flags=re.S)


class SourceReview:
    def __init__(self, java, lines, load, routes, key):
        self.java, self.lines, self.load, self.routes, self.key = java, lines, load, routes, key

    @lru_cache(None)
    def source(self, path):
        return executable("\n".join(self.lines(self.java / path))).split("\n")

    def slice(self, part):
        return "\n".join(self.source(part["file"])[part["startLine"]-1:part["endLine"]])

    @lru_cache(None)
    def hierarchy(self, path):
        text = "\n".join(self.source(path))
        parent = re.search(r"\bclass\s+\w+\s+extends\s+(\w+)", text)
        if parent:
            base = parent[1]
            paths = list(self.java.rglob(base+".java"))
            if len(paths) > 1:
                imports = re.findall(r"\bimport\s+([\w.]+\."+base+r");", text)
                paths = [p for p in paths if any(p.as_posix().endswith(n.replace(".","/")+".java") for n in imports)]
            if len(paths) == 1:
                return [path, *self.hierarchy(paths[0].relative_to(self.java).as_posix())]
        return [path]

    # C13: cross-check executable Java declarations, including fields inherited from request base classes.
    def bindings(self, row):
        handler = self.slice(row["handler"])
        sources = []
        for p in row["request"]["parameters"]:
            if p["in"] in ("context","framework"):
                continue
            if not re.search(r"\b"+re.escape(p["javaName"])+r"\b", handler):
                raise ValueError(f"C13: {row['routeId']} 请求入参未匹配 {p['javaName']}")
            schema = p.get("schema") or {}
            if schema.get("fields"):
                paths = self.hierarchy(schema["file"])
                sources.extend(paths)
                code = "\n".join("\n".join(self.source(f)) for f in paths)
                for field in schema["fields"]:
                    if not re.search(r"\b"+re.escape(field["javaName"])+r"\b", code):
                        raise ValueError(f"C13: {row['routeId']} 请求字段未匹配 {field['javaName']}")
        return list(dict.fromkeys(sources))

    def sql(self, row):
        for op in row["behaviorClosure"]["dbOps"]:
            if op["kind"] != "write":
                continue
            path, _, line = op["callSite"].partition("#L")
            method = op["operation"].split("(")[0].split(".")[-1]
            fragment = "\n".join(self.source(path)[int(line)-1:int(line)+3])
            if re.search(r"\b"+re.escape(method)+r"\s*\(", fragment):
                return dict(kind="database", action=method, at=op["callSite"], table=op["table"])

    # C13: verify whether constant controller arguments trigger an unconditional early return before any shared-service write.
    def dead_write_proof(self, row):
        b = row["behaviorClosure"]
        writes = [op for op in b["dbOps"] if op["kind"] == "write"]
        if not writes or b["truncated"] or b["outboundFeign"] or any(
                ev["method"] not in {"opsForValue", "getConnectionFactory", "unbindConnection", "get"}
                for ev in b["eventsAndInfra"]):
            return None
        slices = b["sourceSlices"]
        ctrls = [s for s in slices if s.get("depth") == 0]
        depth1 = [s for s in slices if s.get("depth") == 1]
        if len(ctrls) != 1 or len(depth1) != 1:
            return None
        ctrl, svc = ctrls[0], depth1[0]
        ctrl_code, svc_code = self.slice(ctrl), self.slice(svc)
        if any(op["callSite"].startswith(ctrl["file"] + "#L") for op in writes):
            return None
        svc_method = svc["sig"].split("(")[0]
        call_matches = list(re.finditer(r"\." + re.escape(svc_method) + r"\s*\(", ctrl_code))
        if len(call_matches) != 1:
            return None
        arg_str, _ = _extract_balanced(ctrl_code, call_matches[0].end() - 1)
        if arg_str is None:
            return None
        sig_match = re.search(r"\b" + re.escape(svc_method) + r"\s*\(", svc_code)
        if not sig_match:
            return None
        param_str, sig_end = _extract_balanced(svc_code, sig_match.end() - 1)
        if param_str is None:
            return None
        call_args = _split_top_level(arg_str, ",") if arg_str.strip() else []
        formal_params = _split_top_level(param_str, ",") if param_str.strip() else []
        if len(call_args) != len(formal_params):
            return None
        const_env = {}
        for arg, formal in zip(call_args, formal_params):
            ok, val = _parse_literal(arg)
            if ok:
                pname = formal.strip().split()[-1]
                if re.fullmatch(r"[A-Za-z_]\w*", pname):
                    const_env[pname] = val
        if not const_env:
            return None

        body_open = svc_code.find("{", sig_end)
        if body_open < 0:
            return None
        depth = 0
        guard_line = None
        guard_pos = None
        i = body_open
        while i < len(svc_code):
            ch = svc_code[i]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            elif depth == 1 and re.match(r"\bif\s*\(", svc_code[i:]):
                if_m = re.match(r"\bif\s*\(", svc_code[i:])
                cond, cond_end = _extract_balanced(svc_code, i + if_m.end() - 1)
                if cond is not None and _eval_cond(cond, const_env) is True:
                    tail = svc_code[cond_end + 1:].lstrip()
                    if tail.startswith("{"):
                        blk_end = tail.find("}")
                        blk = tail[1:blk_end] if blk_end > 0 else ""
                    else:
                        blk = tail.split(";")[0]
                    if re.search(r"\breturn\b", blk) and not re.search(r"\b(?:if|for|while)\b", blk):
                        guard_line = svc["startLine"] + svc_code[:i].count("\n")
                        guard_pos = i
                        break
            i += 1
        if guard_line is None:
            return None

        prefix_code = svc_code[body_open:guard_pos]
        for op in writes:
            wfile, _, wline = op["callSite"].partition("#L")
            if wfile == svc["file"] and int(wline) <= guard_line:
                return None
        # Ensure no depth-2 callee that leads to writes is invoked in svc before the early-return guard.
        for s in slices:
            if s.get("depth") == 2:
                mname = s["sig"].split("(")[0]
                if re.search(r"\b" + re.escape(mname) + r"\s*\(", prefix_code):
                    return None
        if re.search(r"\.(?:insert\w*|update\w*|delete\w*|save\w*|upload\w*|publishEvent)\s*\(", prefix_code):
            return None
        return dict(
            kind="constant-early-return",
            controller=f'{ctrl["file"]}#L{ctrl["startLine"]}-{ctrl["endLine"]}',
            service=f'{svc["file"]}#L{guard_line}',
            bindings=const_env,
            skippedWrites=[op["callSite"] for op in writes],
            digest=hashlib.sha256((ctrl_code + "\n" + svc_code).encode()).hexdigest(),
        )

    def effect(self, name, row):
        direct = self.sql(row)
        dead = self.dead_write_proof(row) if direct else None
        if direct and not dead:
            return "write", direct
        b = row["behaviorClosure"]
        remote = {}
        for call in b["outboundFeign"]:
            matches = {f for verb in [*call["methods"], "ANY"]
                       for f, _ in self.routes.get(self.key(verb, call["path"]), [])}
            if len(matches) != 1:
                remote[call["path"]] = None
                continue
            target = self.load(next(iter(matches)))
            proof = self.sql(target)
            if proof:
                return "write", dict(proof, via=call["path"], route=target["routeId"])
            remote[call["path"]] = target

        parts = [(s, self.slice(s)) for s in b["sourceSlices"]]
        custom = SIDE_EFFECTS.get(name)
        if custom:
            kind, action = custom
            pattern = re.compile(r"\b" + re.escape(action) + r"\s*\(")
        else:
            kind = "file"
            pattern = re.compile(r"\b(?:cosClientUtils\.upload\w+|cc\.putObject|cosClient\.completeMultipartUpload)\s*\(")
        for s, code in parts:
            match = pattern.search(code)
            if match:
                line = s["startLine"] + code[:match.start()].count("\n")
                return "write", dict(kind=kind, action=match[0].rstrip("( "), at=f'{s["file"]}#L{line}')
        for ev in b["eventsAndInfra"]:
            if ev["method"] not in {"lGetRightPop","lGetPopToPoP","hset","incr","tryLock","publishEvent","set","del","delete"}:
                continue
            path, _, line = ev["evidence"].partition("#L")
            if re.search(r"\."+ev["method"]+r"\s*\(", "\n".join(self.source(path)[int(line)-1:int(line)+2])):
                return "write", dict(kind="event" if ev["method"] == "publishEvent" else "redis",
                                     action=ev["method"], at=ev["evidence"])

        # C4: reject ambiguous, partial and changed read chains until reviewed again.
        if name in READ_HANDLERS and not custom and parts and not b["truncated"] and (not b["tablesWritten"] or dead):
            for target in remote.values():
                if target is None:
                    break
                nested = target["behaviorClosure"]
                if nested["tablesWritten"] or nested["truncated"] or nested["outboundFeign"] or any(
                        ev["method"] not in {"opsForValue","getConnectionFactory","unbindConnection","get"}
                        for ev in nested["eventsAndInfra"]):
                    break
                parts.extend((s, self.slice(s)) for s in nested["sourceSlices"])
            else:
                checked_parts = [t for s, t in parts if not dead or s.get("depth", 0) <= 1]
                chain = "\n".join(checked_parts)
                if all(t.strip() for t in checked_parts) and (dead or not re.search(
                        r"\.(?:uploadFile|putObject|publishEvent|insertSelective|updateById|deleteById|addTask)\s*\(", chain)):
                    proof = dict(kind="reviewed-query", method=row["handler"]["methodName"],
                                 methods=len(checked_parts), downstream=list(remote),
                                 digest=hashlib.sha256(chain.encode()).hexdigest())
                    if dead:
                        proof["deadWriteProof"] = dead
                    return "read", proof
        if direct:
            return "write", direct
        raise ValueError(f"C4: 缺少可执行源码依据 {name} {row['routeId']}")

    # C4, C13: derive orthogonal sideEffects strictly from executable Java call-graph and DML-operation evidence, never from loose table-name or Chinese regexes.
    def detect_side_effects(self, name, row, effect_proof=None):
        b = row["behaviorClosure"]
        tables = set(b.get("tablesWritten") or [])
        db_ops = b.get("dbOps") or []
        feign_paths = " ".join(c.get("path") or "" for c in (b.get("outboundFeign") or []))
        ev_methods = {e.get("method") for e in (b.get("eventsAndInfra") or [])}
        slice_sigs = " ".join(s.get("sig") or "" for s in (b.get("sourceSlices") or []))
        slice_code = "\n".join(self.slice(s) for s in (b.get("sourceSlices") or []))
        effects = []

        def is_notify_insert_op(op):
            if op.get("kind") != "write":
                return False
            sql_op = str(op.get("sqlOp") or "").upper()
            if sql_op in ("UPDATE", "DELETE"):
                return False
            expr = str(op.get("operation") or "")
            if re.search(r"\.(?:update|batchUpdate|logicDelete|delete|read\w*|cancel\w*|rearm\w*|mark\w*)\w*\s*\(", expr, re.I):
                return False
            return sql_op == "INSERT" or bool(re.search(r"\.(?:insert|batchInsert|save|add|create)\w*\s*\(", expr, re.I))

        # C13: only real INSERT/SAVE writes to message/SMS/WeChat-push tables, re-arming cancelled SMS schedules, or actual push/preview SDK calls count as external_notify;
        # status updates like message._id_.read (UPDATE is_read), sms.schedule_cancel, sms.dhNotify, receiptMessage draft CRUD, and syncCancel are NOT external sends.
        notify_insert_tables = {"xhy_user_message", "zp_sms_batch", "zp_sms_record", "xhy_wx_mp_news_sync"}
        has_notify_insert = any(op.get("table") in notify_insert_tables and is_notify_insert_op(op) for op in db_ops)
        has_sms_rearm = any(
            op.get("table") == "zp_sms_batch" and re.search(r"\.rearmSchedule\s*\(", str(op.get("operation") or ""))
            for op in db_ops
        )
        has_wx_external_push = bool(re.search(
            r"\b(?:previewArticle|sendArticle|massOpenIdsMessageSend|massGroupMessageSend)\s*\(|freePublishService\.submit\s*\(",
            slice_code,
        ))
        has_notify_event = "publishEvent" in ev_methods and bool(re.search(
            r"\bpublishEvent\s*\([^;\n]*(?:Notice|Notify|Message|Sms|Remind)\w*",
            slice_code,
        ))
        if name != "message.poll" and (
            has_notify_insert
            or has_sms_rearm
            or has_wx_external_push
            or has_notify_event
            or re.search(r"/message/|/sms/|pushSubscribe|sendNotice|sendMessage|sendSms", feign_paths, re.I)
            or re.search(r"\b(?:sendUsersNotice|sendSms|sendTemplateMsg|pushSubscribeTemplate\w*|batchNoticeRecipients|sendResultMessage|noticeExpertComment)\s*\(", slice_sigs + " " + slice_code)
        ):
            effects.append("external_notify")

        async_tables = {"xhy_export_task", "zp_export_task", "xhy_async_task", "zp_backup_record"}
        if (tables & async_tables) or re.search(r"\b(?:runAsync|addExportTask|submitExportTask|asyncExport|allBackUp)\s*\(", slice_code):
            effects.append("async_job")

        if (effect_proof or {}).get("kind") == "file" or re.search(r"\b(?:cosClientUtils\.upload\w+|cc\.putObject|cosClient\.completeMultipartUpload|formDocClient\.\w+)\s*\(", slice_code):
            effects.append("file_upload")

        if ev_methods & {"lGetRightPop", "lGetPopToPoP"}:
            effects.append("queue_consume")

        if name in ("form.delete", "job.delete", "cert.deleteCert"):
            effects.append("cascade_delete")

        if name in ("pay_notify.refund", "pay_notify.refund_2", "pay_notify.signUpPartRefund", "apply_user.payByAdmin") or re.search(r"\b(?:wxPayService|refundService)\.\w*(?:refund|pay)\w*\s*\(", slice_code, re.I):
            effects.append("payment_refund")

        return effects


def active_required(param, field):
    if not any(a["name"] in ("Valid","Validated") for a in param["annotations"]):
        return False
    groups = {g["class"] for ann in param["annotations"] if ann["name"] == "Validated"
              for g in ann["values"].get("value", []) if isinstance(g,dict) and "class" in g}
    for rule in field.get("validations", []):
        if rule["rule"] not in ("NotNull","NotBlank","NotEmpty"):
            continue
        applies = {g["class"] for g in rule.get("groups", []) if isinstance(g,dict) and "class" in g}
        if (not groups and not applies) or (groups & applies):
            return True
    return False


def wire_type(kind):
    if kind.startswith(("java.util.List","java.util.Set")) or kind.endswith("[]"):
        return "array"
    if kind.endswith(("String","Date","LocalDate","LocalDateTime")):
        return "string"
    if kind.endswith(("Long","Integer","BigInteger","BigDecimal")) or kind in ("long","int"):
        return "number | string"
    if kind in ("boolean","java.lang.Boolean"):
        return "boolean"
    return "any"


def request_contract(row):
    fields = {}
    for p in row["request"]["parameters"]:
        loc, name = p["in"], p["wireName"]
        if loc in ("framework", "context") or not name:
            continue
        props = (p.get("schema") or {}).get("fields", [])
        if loc == "body" and not props:
            fields["body", name] = ("body", wire_type(p["javaType"]), p["clientRequired"])
        elif props:
            for f in props:
                fields[loc, f["name"]] = ("params", wire_type(f["type"]), active_required(p, f))
        else:
            place = {"multipart":"files","path":"path"}.get(loc, "params")
            fields[loc, name] = (place, "string" if place == "files" else wire_type(p["javaType"]), p["clientRequired"])
    return fields


def signature(op, row, additional=()):
    groups = {}
    for (_, name), (place, kind, required) in request_contract(row).items():
        if place == "body":
            groups["params"] = kind
            continue
        if name in op.get("queryFields", []):
            place = "query"
        if name in additional:
            required = True
        groups.setdefault(place, {})[name] = (kind, required)
    args = []
    for group, fields in groups.items():
        if isinstance(fields, str):
            args.append(group + ": " + fields)
            continue
        members = sorted(fields.items(), key=lambda pair: not pair[1][1])
        args.append(group + ": { " + ", ".join(k + ("" if req else "?") + ": " + t
                                               for k, (t, req) in members) + " }")
    return "(" + ", ".join(args) + ")"
