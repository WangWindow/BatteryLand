"""Human-readable rendering for ``batteryland storage report``."""

from __future__ import annotations

import unicodedata
from collections import OrderedDict

from batteryland.storage.migrations import MigrationProposal
from batteryland.storage.report import StorageRecord, StorageReport, format_size

PURPOSE_LABELS = {
    "state": "状态",
    "blob": "数据",
    "derived": "派生",
    "cache": "缓存",
    "logs": "日志",
    "runtime": "运行时",
    "scratch": "临时",
}

KIND_LABELS = {
    "unknown_directory": "未登记的目录",
    "unknown_file": "未登记的文件",
    "artifact_missing": "产物文件缺失",
    "artifact_invalid": "产物路径异常",
    "checkpoint_file_missing": "权重文件缺失",
    "checkpoint_file_invalid": "权重路径异常",
    "experiment_directory_orphan": "无对应实验行的目录",
    "experiment_row_orphan": "无目录的实验行",
    "checkpoint_directory_orphan": "无对应权重行的目录",
    "checkpoint_row_orphan": "无目录的权重行",
    "document_file_missing": "文档文件缺失",
    "document_file_invalid": "文档路径异常",
    "empty_directory": "空目录",
    "dangling_symlink": "失效链接",
    "shared_workspace": "共享工作区",
    "workspace_unreferenced": "未被引用的共享工作区",
    "workspace_reference_missing": "准备信息引用的工作区缺失",
    "cache_age": "缓存年龄",
    "runtime_revision": "运行时修订",
    "database_backup": "数据库备份",
    "database": "数据库文件",
    "database_missing": "数据库缺失",
    "database_error": "数据库读取失败",
    "migration_proposal": "迁移试运行提案",
}

KIND_ORDER = tuple(KIND_LABELS)
_SEVERITY_LABELS = {"ok": "正常", "info": "提示", "warning": "警告"}


def render_text(report: StorageReport) -> str:
    """Format one report as the operator-facing Chinese text output."""
    name_width = (
        max([_text_width("根目录")] + [_text_width(record.subject) for record in report.roots]) + 2
    )
    purpose_width = (
        max(
            [_text_width("用途")]
            + [
                _text_width(PURPOSE_LABELS.get(str(record.data.get("purpose")), "未知"))
                for record in report.roots
            ]
        )
        + 2
    )
    lines = [
        "存储报告",
        f"数据目录: {report.data_dir}",
        "",
        f"{_pad('根目录', name_width)}{_pad('用途', purpose_width)}"
        f"{'文件数':>10}{'大小':>14}  状态",
    ]
    for record in report.roots:
        purpose = PURPOSE_LABELS.get(str(record.data.get("purpose")), "未知")
        exists = bool(record.data.get("exists"))
        size = format_size(record.size_bytes) if exists else "-"
        count = str(record.file_count) if exists else "-"
        state = "预留" if record.data.get("reserved") else _SEVERITY_LABELS[record.severity]
        lines.append(
            f"{_pad(record.subject, name_width)}{_pad(purpose, purpose_width)}"
            f"{count:>10}{size:>14}  {state}"
        )
    lines.append("")

    grouped: OrderedDict[str, list[StorageRecord]] = OrderedDict()
    for record in report.findings:
        grouped.setdefault(record.kind, []).append(record)
    if grouped:
        lines.append("发现")
    for kind in sorted(grouped, key=_kind_order):
        records = grouped[kind]
        lines.append(f"【{KIND_LABELS.get(kind, kind)}】（{len(records)}）")
        for record in records:
            mark = _SEVERITY_LABELS[record.severity]
            lines.append(f"  [{mark}] {record.subject}: {record.detail}")
        lines.append("")

    summary = report.summary()
    existing = sum(bool(record.data.get("exists")) for record in report.roots)
    lines.append(
        f"总计：{summary['roots']} 个登记根目录（{existing} 个存在），"
        f"{summary['root_files']} 个文件，{format_size(int(summary['root_bytes']))}；"
        f"{summary['warnings']} 条警告，{summary['infos']} 条提示。"
    )
    return "\n".join(lines)


def _text_width(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(char) in {"W", "F"} else 1 for char in text)


def _pad(text: str, width: int) -> str:
    return text + " " * max(0, width - _text_width(text))


def _kind_order(kind: str) -> tuple[int, str]:
    try:
        return KIND_ORDER.index(kind), ""
    except ValueError:
        return len(KIND_ORDER), kind


def render_proposals(
    data_dir: str,
    proposals: tuple[MigrationProposal, ...],
) -> str:
    """Format the dry-run migration proposals for an operator."""
    lines = [
        "迁移提案（仅试运行，未创建、移动或删除任何文件）",
        f"数据目录: {data_dir}",
        "",
    ]
    if not proposals:
        lines.append("没有需要处理的迁移项。")
        return "\n".join(lines)
    for proposal in proposals:
        size = f"（{format_size(proposal.size_bytes)}）" if proposal.size_bytes else ""
        lines.append(f"【{proposal.label}】{proposal.subject}{size}")
        lines.append(f"  原因：{proposal.reason}")
    lines.append("")
    lines.append(f"总计：{len(proposals)} 项提案；本命令不会修改数据目录。")
    return "\n".join(lines)
