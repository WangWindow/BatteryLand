"""Read DeepPlatform declarations without executing uploaded code."""

import ast
import json
import re
import sys

_IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,63}")


def _registration(node: ast.expr, name: str) -> tuple[str, str] | None:
    target = node.func if isinstance(node, ast.Call) else node
    if not (
        isinstance(target, ast.Attribute)
        and target.attr == "register"
        and isinstance(target.value, ast.Attribute)
        and isinstance(target.value.value, ast.Name)
        and target.value.value.id == "R"
    ):
        return None
    if isinstance(node, ast.Call):
        if node.keywords or len(node.args) > 1:
            raise ValueError("注册装饰器只能填写一个名称。")
        if node.args:
            arg = node.args[0]
            if not isinstance(arg, ast.Constant) or not isinstance(
                arg.value, str
            ):
                raise ValueError("注册名必须是字符串常量。")
            name = arg.value
    if not _IDENTIFIER.fullmatch(name):
        raise ValueError("组件名称应为字母开头的英文标识符，最长 64 位。")
    return target.value.attr.lower(), name


def _parameters(node: ast.ClassDef | ast.FunctionDef) -> list[dict]:
    if isinstance(node, ast.ClassDef):
        init = next(
            (
                f
                for f in node.body
                if isinstance(f, ast.FunctionDef) and f.name == "__init__"
            ),
            None,
        )
        if init is None:
            return []
        args = init.args
        drop = 1
    else:
        args = node.args
        drop = 0
    if args.posonlyargs or args.vararg or args.kwarg:
        raise ValueError("构造参数需要显式的关键字名称。")
    positional = args.args[drop:]
    defaults = [None] * (len(positional) - len(args.defaults)) + args.defaults
    fields = []
    for arg, value in zip(
        positional + args.kwonlyargs, defaults + args.kw_defaults, strict=True
    ):
        if not _IDENTIFIER.fullmatch(arg.arg):
            raise ValueError("构造参数名必须是字母开头的英文标识符。")
        field = {"name": arg.arg, "required": value is None}
        if value is not None:
            field["default"] = ast.unparse(value)[:160]
        if arg.annotation is not None:
            field["annotation"] = ast.unparse(arg.annotation)[:100]
        fields.append(field)
    if len(fields) > 64:
        raise ValueError("组件参数超过 64 项。")
    return fields


def declaration(source: str) -> dict:
    tree = ast.parse(source, filename="component.py")
    found = []
    for node in tree.body:
        if not isinstance(node, (ast.ClassDef, ast.FunctionDef)):
            continue
        for decorator in node.decorator_list:
            registration = _registration(decorator, node.name)
            if not registration:
                continue
            scope, name = registration
            params = _parameters(node)
            methods = {
                f.name for f in node.body if isinstance(f, ast.FunctionDef)
            }
            if isinstance(node, ast.ClassDef):
                required = {
                    "model": "forward",
                    "schedulers": "build",
                    "hook": "run",
                }
                method = required.get(scope)
                if method and method not in methods:
                    raise ValueError(f"{scope} 类需提供 {method} 方法。")
            if (
                scope == "optimizers"
                and isinstance(node, ast.ClassDef)
                and "build" not in methods
            ):
                raise ValueError("优化器类需提供 build 方法。")
            if scope == "optimizers" and not {"model", "lr"} <= {
                p["name"] for p in params
            }:
                raise ValueError("优化器构造函数需包含 model 和 lr。")
            found.append(
                {
                    "scope": scope,
                    "type": name,
                    "symbol": node.name,
                    "parameters": params,
                    "summary": (ast.get_docstring(node) or "")[:1000],
                }
            )
    if len(found) != 1:
        raise ValueError(
            "每个文件需包含一个 @R.类别.register 注册的类或构造函数。"
        )
    return found[0]


def describe() -> None:
    source = sys.stdin.buffer.read(256 * 1024 + 1)
    try:
        if len(source) > 256 * 1024:
            raise ValueError("源码超过 256 KiB。")
        result = declaration(source.decode("utf-8-sig"))
    except SyntaxError as exc:
        result = {
            "error": f"Python 第 {exc.lineno} 行语法错误，{exc.msg[:100]}"
        }
    except ValueError as exc:
        result = {"error": str(exc)[:240]}
    except RecursionError, TypeError:
        result = {"error": "声明过于复杂，无法读取组件参数。"}
    print(json.dumps(result, allow_nan=False))
