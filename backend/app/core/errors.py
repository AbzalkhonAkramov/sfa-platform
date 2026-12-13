from fastapi import HTTPException, status


class AppError(HTTPException):
    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(status_code=status_code, detail={"code": code, "message": message})


def not_found(what: str = "Запись") -> AppError:
    return AppError(status.HTTP_404_NOT_FOUND, "not_found", f"{what} не найдена")


def conflict(code: str, message: str) -> AppError:
    return AppError(status.HTTP_409_CONFLICT, code, message)


def bad_request(code: str, message: str) -> AppError:
    return AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, code, message)


def unauthorized(message: str = "Требуется вход") -> AppError:
    return AppError(status.HTTP_401_UNAUTHORIZED, "unauthorized", message)


def forbidden(message: str = "Недостаточно прав") -> AppError:
    return AppError(status.HTTP_403_FORBIDDEN, "forbidden", message)
