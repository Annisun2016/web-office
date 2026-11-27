package internal_test

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

const MAX_EFFECTIVE_FUNC_LINES = 40

var allowedLoopIdents = map[string]bool{
	"_": true,
	"i": true,
	"j": true,
	"k": true,
}

func TestServerCodeQualityGates(testObj *testing.T) {
	serverRoot, err := filepath.Abs("..")
	if err != nil {
		testObj.Fatalf("resolve server root failed: %v", err)
	}
	fileSet := token.NewFileSet()
	var violations []string

	walkErr := filepath.WalkDir(serverRoot, func(fullPath string, entry fs.DirEntry, walkInErr error) error {
		if walkInErr != nil {
			return walkInErr
		}
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") {
			return nil
		}
		fileViolations, checkErr := inspectGoFile(fileSet, fullPath)
		if checkErr != nil {
			return checkErr
		}
		violations = append(violations, fileViolations...)
		return nil
	})
	if walkErr != nil {
		testObj.Fatalf("walk server go files failed: %v", walkErr)
	}
	if len(violations) > 0 {
		testObj.Fatalf("Go quality gate violations (%d):\n%s", len(violations), strings.Join(violations, "\n"))
	}
}

func inspectGoFile(fileSet *token.FileSet, fullPath string) ([]string, error) {
	parsedFile, err := parser.ParseFile(fileSet, fullPath, nil, parser.ParseComments)
	if err != nil {
		return nil, fmt.Errorf("parse %s: %w", fullPath, err)
	}
	var issues []string
	issues = append(issues, checkForbiddenComments(fileSet, parsedFile)...)
	ast.Inspect(parsedFile, func(node ast.Node) bool {
		switch typed := node.(type) {
		case *ast.FuncDecl:
			if msg := checkFuncLineLimit(fileSet, parsedFile, typed.Name.Name, typed.Body); msg != "" {
				issues = append(issues, msg)
			}
			issues = append(issues, checkFuncParamsAndReceivers(fileSet, typed)...)
		case *ast.AssignStmt:
			issues = append(issues, checkAssignIdentsAndBlankErrors(fileSet, typed)...)
		case *ast.ValueSpec:
			issues = append(issues, checkValueSpecIdents(fileSet, typed)...)
		}
		return true
	})
	return issues, nil
}

func checkForbiddenComments(fileSet *token.FileSet, parsedFile *ast.File) []string {
	var issues []string
	bannedMarkers := []string{"TODO", "FIXME", "// ...", "/* 省略 */", "rest of implementation"}
	for _, grp := range parsedFile.Comments {
		for _, cmt := range grp.List {
			for _, marker := range bannedMarkers {
				if strings.Contains(cmt.Text, marker) {
					pos := fileSet.Position(cmt.Pos())
					issues = append(issues, fmt.Sprintf("%s:%d: forbidden placeholder comment %q", pos.Filename, pos.Line, marker))
				}
			}
		}
	}
	return issues
}

func checkFuncLineLimit(fileSet *token.FileSet, parsedFile *ast.File, funcName string, body *ast.BlockStmt) string {
	if body == nil {
		return ""
	}
	startLine := fileSet.Position(body.Lbrace).Line
	endLine := fileSet.Position(body.Rbrace).Line
	commentOnlyLines := collectCommentLines(fileSet, parsedFile)
	codeLines := collectASTOccupiedLines(fileSet, body)

	effectiveCount := 0
	for lineNum := startLine + 1; lineNum < endLine; lineNum++ {
		if codeLines[lineNum] && !commentOnlyLines[lineNum] {
			effectiveCount++
		}
	}
	if effectiveCount > MAX_EFFECTIVE_FUNC_LINES {
		pos := fileSet.Position(body.Lbrace)
		return fmt.Sprintf("%s:%d: function %s has %d effective lines (max %d)", pos.Filename, pos.Line, funcName, effectiveCount, MAX_EFFECTIVE_FUNC_LINES)
	}
	return ""
}

func collectCommentLines(fileSet *token.FileSet, parsedFile *ast.File) map[int]bool {
	pureComments := make(map[int]bool)
	for _, grp := range parsedFile.Comments {
		for _, cmt := range grp.List {
			start := fileSet.Position(cmt.Pos()).Line
			end := fileSet.Position(cmt.End()).Line
			for lineNum := start; lineNum <= end; lineNum++ {
				pureComments[lineNum] = true
			}
		}
	}
	return pureComments
}

func collectASTOccupiedLines(fileSet *token.FileSet, body *ast.BlockStmt) map[int]bool {
	lines := make(map[int]bool)
	ast.Inspect(body, func(node ast.Node) bool {
		if node == nil || node == body {
			return true
		}
		start := fileSet.Position(node.Pos()).Line
		end := fileSet.Position(node.End()).Line
		for lineNum := start; lineNum <= end; lineNum++ {
			lines[lineNum] = true
		}
		return true
	})
	return lines
}

func checkFuncParamsAndReceivers(fileSet *token.FileSet, fn *ast.FuncDecl) []string {
	var issues []string
	checkFieldList := func(fields *ast.FieldList) {
		if fields == nil {
			return
		}
		for _, field := range fields.List {
			for _, ident := range field.Names {
				if len(ident.Name) == 1 && !allowedLoopIdents[ident.Name] {
					pos := fileSet.Position(ident.Pos())
					issues = append(issues, fmt.Sprintf("%s:%d: single-letter parameter/receiver %q in %s", pos.Filename, pos.Line, ident.Name, fn.Name.Name))
				}
			}
		}
	}
	checkFieldList(fn.Recv)
	checkFieldList(fn.Type.Params)
	checkFieldList(fn.Type.Results)
	return issues
}

func checkAssignIdentsAndBlankErrors(fileSet *token.FileSet, assign *ast.AssignStmt) []string {
	var issues []string
	if len(assign.Lhs) == 1 && len(assign.Rhs) == 1 {
		if ident, isIdent := assign.Lhs[0].(*ast.Ident); isIdent && ident.Name == "_" {
			pos := fileSet.Position(assign.Pos())
			issues = append(issues, fmt.Sprintf("%s:%d: forbidden '_ = expr' swallowed return value", pos.Filename, pos.Line))
		}
	}
	if assign.Tok == token.DEFINE {
		for _, expr := range assign.Lhs {
			if ident, isIdent := expr.(*ast.Ident); isIdent && len(ident.Name) == 1 && !allowedLoopIdents[ident.Name] {
				pos := fileSet.Position(ident.Pos())
				issues = append(issues, fmt.Sprintf("%s:%d: single-letter variable %q", pos.Filename, pos.Line, ident.Name))
			}
		}
	}
	return issues
}

func checkValueSpecIdents(fileSet *token.FileSet, spec *ast.ValueSpec) []string {
	var issues []string
	for _, ident := range spec.Names {
		if len(ident.Name) == 1 && !allowedLoopIdents[ident.Name] {
			pos := fileSet.Position(ident.Pos())
			issues = append(issues, fmt.Sprintf("%s:%d: single-letter declaration %q", pos.Filename, pos.Line, ident.Name))
		}
	}
	return issues
}
