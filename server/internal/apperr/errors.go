package apperr

import (
	"errors"
	"fmt"
	"net/http"
)

// ErrorCode 定义服务端统一领域错误分类码。
type ErrorCode string

const (
	CODE_BAD_REQUEST                 ErrorCode = "BAD_REQUEST"
	CODE_UNAUTHORIZED                ErrorCode = "UNAUTHORIZED"
	CODE_FORBIDDEN                   ErrorCode = "FORBIDDEN"
	CODE_NOT_FOUND                   ErrorCode = "NOT_FOUND"
	CODE_CONFLICT                    ErrorCode = "CONFLICT"
	CODE_PAYLOAD_TOO_LARGE           ErrorCode = "PAYLOAD_TOO_LARGE"
	CODE_TOO_MANY_REQUESTS           ErrorCode = "TOO_MANY_REQUESTS"
	CODE_INTERNAL                    ErrorCode = "INTERNAL_ERROR"
	CODE_LINK_PASSWORD_REQUIRED      ErrorCode = "LINK_PASSWORD_REQUIRED"
	CODE_LINK_INTERNAL_AUTH_REQUIRED ErrorCode = "LINK_INTERNAL_AUTH_REQUIRED"
	CODE_LINK_EXPIRED                ErrorCode = "LINK_EXPIRED"
)

// AppError 携带业务错误码、对客户端安全可读的描述与底层错误链。
type AppError struct {
	Code       ErrorCode
	StatusCode int
	Message    string
	Cause      error
}

// Error 返回完整上下文错误信息用于服务端日志与错误链追踪。
func (appErr *AppError) Error() string {
	if appErr.Cause != nil {
		return fmt.Sprintf("[%s] %s: %v", appErr.Code, appErr.Message, appErr.Cause)
	}
	return fmt.Sprintf("[%s] %s", appErr.Code, appErr.Message)
}

// Unwrap 暴露底层原因供 errors.Is / errors.As 解包。
func (appErr *AppError) Unwrap() error {
	return appErr.Cause
}

// New 创建不带底层错误链的领域错误。
func New(code ErrorCode, statusCode int, message string) *AppError {
	return &AppError{
		Code:       code,
		StatusCode: statusCode,
		Message:    message,
	}
}

// Wrap 创建携带底层原因的领域错误。
func Wrap(code ErrorCode, statusCode int, message string, cause error) *AppError {
	return &AppError{
		Code:       code,
		StatusCode: statusCode,
		Message:    message,
		Cause:      cause,
	}
}

// BadRequest 构造 400 参数或状态非法错误。
func BadRequest(message string) *AppError {
	return New(CODE_BAD_REQUEST, http.StatusBadRequest, message)
}

// Unauthorized 构造 401 未认证或令牌失效错误。
func Unauthorized(message string) *AppError {
	return New(CODE_UNAUTHORIZED, http.StatusUnauthorized, message)
}

// Forbidden 构造 403 越权拦截错误。
func Forbidden(message string) *AppError {
	return New(CODE_FORBIDDEN, http.StatusForbidden, message)
}

// NotFound 构造 404 资源不存在错误。
func NotFound(message string) *AppError {
	return New(CODE_NOT_FOUND, http.StatusNotFound, message)
}

// Conflict 构造 409 唯一约束或并发状态冲突错误。
func Conflict(message string) *AppError {
	return New(CODE_CONFLICT, http.StatusConflict, message)
}

// PayloadTooLarge 构造 413 请求实体体积超限错误。
func PayloadTooLarge(message string) *AppError {
	return New(CODE_PAYLOAD_TOO_LARGE, http.StatusRequestEntityTooLarge, message)
}

// TooManyRequests 构造 429 频率限制封禁错误。
func TooManyRequests(message string) *AppError {
	return New(CODE_TOO_MANY_REQUESTS, http.StatusTooManyRequests, message)
}

// Internal 构造 500 内部系统错误并包装底层原因。
func Internal(contextMsg string, cause error) *AppError {
	return Wrap(CODE_INTERNAL, http.StatusInternalServerError, contextMsg, cause)
}

// AsAppError 将任意 error 转换为统一 *AppError。
func AsAppError(err error) *AppError {
	if err == nil {
		return nil
	}
	var target *AppError
	if errors.As(err, &target) {
		return target
	}
	return Internal("unexpected server error", err)
}
