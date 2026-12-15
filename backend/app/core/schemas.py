from typing import Annotated

from pydantic import BeforeValidator


def _strip(v):
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


# строка: пробелы по краям убираются, пустая -> None
Str = Annotated[str | None, BeforeValidator(_strip)]
ReqStr = Annotated[str, BeforeValidator(_strip)]
