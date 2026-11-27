package vfs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

// MetadataFieldOption 定义单选/多选元数据字段的枚举项。
type MetadataFieldOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// MetadataFieldDef 定义自定义元数据模板内的类型化字段。
type MetadataFieldDef struct {
	ID          string                `json:"id"`
	TemplateID  string                `json:"templateId"`
	Name        string                `json:"name"`
	Description string                `json:"description"`
	FieldType   string                `json:"fieldType"`
	Options     []MetadataFieldOption `json:"options"`
	SortOrder   int                   `json:"sortOrder"`
}

// MetadataTemplateDef 定义自定义元数据模板及其全部字段。
type MetadataTemplateDef struct {
	ID          string             `json:"id"`
	Name        string             `json:"name"`
	Description string             `json:"description"`
	IsVisible   bool               `json:"isVisible"`
	Fields      []MetadataFieldDef `json:"fields"`
	CreatedAt   time.Time          `json:"createdAt"`
}

// CreateMetadataTemplateInput 定义管理员创建自定义元数据模板的入参。
type CreateMetadataTemplateInput struct {
	Name        string             `json:"name"`
	Description string             `json:"description"`
	Fields      []MetadataFieldDef `json:"fields"`
}

// BindMetadataInput 定义将元数据模板绑定至目录/文件及级联扩散的入参。
type BindMetadataInput struct {
	TemplateID      string `json:"templateId"`
	IsCascade       bool   `json:"isCascade"`
	CascadeConflict string `json:"cascadeConflict"`
}

// MetadataValueInput 定义写入单个字段属性值的入参。
type MetadataValueInput struct {
	FieldID   string   `json:"fieldId"`
	RawValue  string   `json:"rawValue"`
	OptionIDs []string `json:"optionIds"`
}

// EntryMetadataBundle 返回绑定在指定条目上的模板、是否级联来源及当前已填字段值。
type EntryMetadataBundle struct {
	TemplateID     string            `json:"templateId"`
	TemplateName   string            `json:"templateName"`
	IsCascade      bool              `json:"isCascade"`
	SourceFolderID string            `json:"sourceFolderId,omitempty"`
	Fields         []MetadataFieldDef `json:"fields"`
	Values         map[string]any    `json:"values"`
}

// CreateMetadataTemplate 由管理员创建类型化自定义元数据模板及字段列表。
func (svc *Service) CreateMetadataTemplate(
	ctx context.Context,
	actor AccessContext,
	input CreateMetadataTemplateInput,
) (MetadataTemplateDef, error) {
	if !access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal {
		return MetadataTemplateDef{}, apperr.Forbidden("only portal owner or admin can create metadata templates")
	}
	cleanName := strings.TrimSpace(input.Name)
	if cleanName == "" || len(input.Fields) == 0 {
		return MetadataTemplateDef{}, apperr.BadRequest("metadata template name and at least one field are required")
	}
	var out MetadataTemplateDef
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		tpl, err := insertMetadataTemplateHeaderInTx(ctx, tx, cleanName, strings.TrimSpace(input.Description), actor.UserID)
		if err != nil {
			return err
		}
		fields, err := insertMetadataFieldsInTx(ctx, tx, tpl.ID, input.Fields)
		if err != nil {
			return err
		}
		tpl.Fields = fields
		out = tpl
		return nil
	})
	return out, err
}

func insertMetadataTemplateHeaderInTx(
	ctx context.Context,
	tx pgx.Tx,
	name string,
	description string,
	creatorUserID string,
) (MetadataTemplateDef, error) {
	tpl := MetadataTemplateDef{Name: name, Description: description, IsVisible: true}
	const sqlText = `
INSERT INTO metadata_templates (name, description, is_visible, created_by)
VALUES ($1, $2, TRUE, $3::uuid)
RETURNING id::text, created_at`
	if err := tx.QueryRow(ctx, sqlText, name, description, creatorUserID).Scan(&tpl.ID, &tpl.CreatedAt); err != nil {
		return MetadataTemplateDef{}, apperr.Conflict("metadata template name already exists")
	}
	return tpl, nil
}

func insertMetadataFieldsInTx(ctx context.Context, tx pgx.Tx, templateID string, rawFields []MetadataFieldDef) ([]MetadataFieldDef, error) {
	saved := make([]MetadataFieldDef, 0, len(rawFields))
	for idx, item := range rawFields {
		if !isValidMetadataFieldType(item.FieldType) || strings.TrimSpace(item.Name) == "" {
			return nil, apperr.BadRequest("invalid metadata field name or fieldType")
		}
		opts := make([]MetadataFieldOption, 0, len(item.Options))
		for optIdx, rawOpt := range item.Options {
			optID := strings.TrimSpace(rawOpt.ID)
			if optID == "" {
				optID = fmt.Sprintf("opt_%d_%d", idx+1, optIdx+1)
			}
			opts = append(opts, MetadataFieldOption{ID: optID, Label: strings.TrimSpace(rawOpt.Label)})
		}
		optsJSON, err := json.Marshal(opts)
		if err != nil {
			return nil, apperr.Internal("vfs.insertMetadataFieldsInTx marshal options", err)
		}
		field := MetadataFieldDef{
			TemplateID: templateID, Name: strings.TrimSpace(item.Name),
			Description: strings.TrimSpace(item.Description), FieldType: item.FieldType,
			Options: opts, SortOrder: idx + 1,
		}
		const sqlText = `
INSERT INTO metadata_fields (template_id, name, description, field_type, options_json, sort_order)
VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6) RETURNING id::text`
		if err := tx.QueryRow(ctx, sqlText, templateID, field.Name, field.Description, field.FieldType, string(optsJSON), field.SortOrder).Scan(&field.ID); err != nil {
			return nil, apperr.Internal("vfs.insertMetadataFieldsInTx insert", err)
		}
		saved = append(saved, field)
	}
	return saved, nil
}

func isValidMetadataFieldType(fieldType string) bool {
	switch fieldType {
	case "string", "date", "number", "single_choice", "multi_choice":
		return true
	default:
		return false
	}
}

// ListMetadataTemplates 返回门户可见的全部自定义元数据模板及字段定义。
func (svc *Service) ListMetadataTemplates(ctx context.Context, actor AccessContext) ([]MetadataTemplateDef, error) {
	if !actor.IsAuthenticated {
		return nil, apperr.Unauthorized("authentication required")
	}
	rows, err := svc.pool.Query(ctx, "SELECT id::text, name, description, is_visible, created_at FROM metadata_templates WHERE is_visible = TRUE ORDER BY created_at ASC")
	if err != nil {
		return nil, apperr.Internal("vfs.ListMetadataTemplates query", err)
	}
	defer rows.Close()

	templates := make([]MetadataTemplateDef, 0)
	templateIDs := make([]string, 0)
	for rows.Next() {
		var tpl MetadataTemplateDef
		if err := rows.Scan(&tpl.ID, &tpl.Name, &tpl.Description, &tpl.IsVisible, &tpl.CreatedAt); err != nil {
			return nil, apperr.Internal("vfs.ListMetadataTemplates scan", err)
		}
		tpl.Fields = []MetadataFieldDef{}
		templates = append(templates, tpl)
		templateIDs = append(templateIDs, tpl.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("vfs.ListMetadataTemplates rows", err)
	}
	if len(templateIDs) == 0 {
		return templates, nil
	}
	fieldsByTemplate, err := loadBatchTemplateFieldsMap(ctx, svc.pool, templateIDs)
	if err != nil {
		return nil, err
	}
	for idx := range templates {
		if groupedFields, hasFields := fieldsByTemplate[templates[idx].ID]; hasFields {
			templates[idx].Fields = groupedFields
		}
	}
	return templates, nil
}

func loadBatchTemplateFieldsMap(ctx context.Context, querier db.Querier, templateIDs []string) (map[string][]MetadataFieldDef, error) {
	const sqlText = `
SELECT id::text, template_id::text, name, description, field_type, options_json, sort_order
FROM metadata_fields
WHERE template_id = ANY($1::uuid[])
ORDER BY template_id, sort_order ASC`
	rows, err := querier.Query(ctx, sqlText, templateIDs)
	if err != nil {
		return nil, apperr.Internal("vfs.loadBatchTemplateFieldsMap query", err)
	}
	defer rows.Close()

	grouped := make(map[string][]MetadataFieldDef, len(templateIDs))
	for rows.Next() {
		var fld MetadataFieldDef
		var optsRaw []byte
		if scanErr := rows.Scan(&fld.ID, &fld.TemplateID, &fld.Name, &fld.Description, &fld.FieldType, &optsRaw, &fld.SortOrder); scanErr != nil {
			return nil, apperr.Internal("vfs.loadBatchTemplateFieldsMap scan", scanErr)
		}
		if len(optsRaw) > 0 {
			if unmarshalErr := json.Unmarshal(optsRaw, &fld.Options); unmarshalErr != nil {
				return nil, apperr.Internal("vfs.loadBatchTemplateFieldsMap unmarshal options", unmarshalErr)
			}
		}
		grouped[fld.TemplateID] = append(grouped[fld.TemplateID], fld)
	}
	return grouped, rows.Err()
}

// BindMetadataTemplate 将元数据模板绑定至目录或单文件；当对目录开启 isCascade 时自动向子树全量扩散。
func (svc *Service) BindMetadataTemplate(
	ctx context.Context,
	actor AccessContext,
	entryType string,
	entryID string,
	input BindMetadataInput,
) error {
	conflictMode := strings.ToLower(strings.TrimSpace(input.CascadeConflict))
	if conflictMode != "overwrite" {
		conflictMode = "skip"
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := svc.verifyCanEditEntryMetadataInTx(ctx, tx, actor, entryType, entryID); err != nil {
			return err
		}
		sourceFolderID := ""
		if entryType == "folder" && input.IsCascade {
			sourceFolderID = entryID
		}
		if err := upsertSingleMetadataLinkInTx(ctx, tx, input.TemplateID, entryType, entryID, input.IsCascade, sourceFolderID, conflictMode, actor.UserID, true); err != nil {
			return err
		}
		if entryType == "folder" && input.IsCascade {
			return cascadeMetadataToSubtreeInTx(ctx, tx, entryID, input.TemplateID, conflictMode, actor.UserID)
		}
		return nil
	})
}

func cascadeMetadataToSubtreeInTx(
	ctx context.Context,
	tx pgx.Tx,
	rootFolderID string,
	templateID string,
	conflictMode string,
	actorUserID string,
) error {
	shouldOverwrite := conflictMode == "overwrite"
	subFolderIDs, err := queryUUIDStringList(ctx, tx, "SELECT folder_id::text FROM folder_tree WHERE parent_id = $1::uuid AND level >= 1", rootFolderID)
	if err != nil {
		return err
	}
	for _, sfID := range subFolderIDs {
		if err := upsertSingleMetadataLinkInTx(ctx, tx, templateID, "folder", sfID, true, rootFolderID, conflictMode, actorUserID, shouldOverwrite); err != nil {
			return err
		}
	}
	subFileIDs, err := queryUUIDStringList(ctx, tx,
		"SELECT fl.id::text FROM files fl JOIN folder_tree ft ON ft.folder_id = fl.folder_id WHERE ft.parent_id = $1::uuid",
		rootFolderID,
	)
	if err != nil {
		return err
	}
	for _, fileID := range subFileIDs {
		if err := upsertSingleMetadataLinkInTx(ctx, tx, templateID, "file", fileID, true, rootFolderID, conflictMode, actorUserID, shouldOverwrite); err != nil {
			return err
		}
	}
	return nil
}

func upsertSingleMetadataLinkInTx(
	ctx context.Context,
	tx pgx.Tx,
	templateID string,
	entryType string,
	entryID string,
	isCascade bool,
	sourceFolderID string,
	conflictMode string,
	actorUserID string,
	shouldOverwrite bool,
) error {
	conflictClause := "DO NOTHING"
	if shouldOverwrite {
		conflictClause = "DO UPDATE SET is_cascade = EXCLUDED.is_cascade, source_folder_id = EXCLUDED.source_folder_id, cascade_conflict = EXCLUDED.cascade_conflict"
	}
	sqlText := `
INSERT INTO metadata_links (template_id, entry_type, entry_id, is_cascade, source_folder_id, cascade_conflict, created_by)
VALUES ($1::uuid, $2, $3::uuid, $4, NULLIF($5, '')::uuid, $6, $7::uuid)
ON CONFLICT (template_id, entry_type, entry_id) ` + conflictClause
	if _, err := tx.Exec(ctx, sqlText, templateID, entryType, entryID, isCascade, sourceFolderID, conflictMode, actorUserID); err != nil {
		return apperr.Internal("vfs.upsertSingleMetadataLinkInTx exec", err)
	}
	return nil
}

// inheritCascadeMetadataToEntryInTx 在级联目录下新建子目录或新上传文件时，自动继承父目录上的级联元数据绑定。
func inheritCascadeMetadataToEntryInTx(
	ctx context.Context,
	tx pgx.Tx,
	parentFolderID string,
	entryType string,
	entryID string,
	actorUserID string,
) error {
	const sqlText = `
SELECT template_id::text, COALESCE(source_folder_id::text, $1), cascade_conflict
FROM metadata_links
WHERE entry_type = 'folder' AND entry_id = $1::uuid AND is_cascade = TRUE`
	rows, err := tx.Query(ctx, sqlText, parentFolderID)
	if err != nil {
		return apperr.Internal("vfs.inheritCascadeMetadataToEntryInTx query", err)
	}
	defer rows.Close()

	type inheritedSpec struct {
		tplID    string
		srcID    string
		conflict string
	}
	var specs []inheritedSpec
	for rows.Next() {
		var sp inheritedSpec
		if err := rows.Scan(&sp.tplID, &sp.srcID, &sp.conflict); err != nil {
			return apperr.Internal("vfs.inheritCascadeMetadataToEntryInTx scan", err)
		}
		specs = append(specs, sp)
	}
	if err := rows.Err(); err != nil {
		return apperr.Internal("vfs.inheritCascadeMetadataToEntryInTx rows", err)
	}
	for _, sp := range specs {
		if err := upsertSingleMetadataLinkInTx(ctx, tx, sp.tplID, entryType, entryID, true, sp.srcID, sp.conflict, actorUserID, false); err != nil {
			return err
		}
	}
	return nil
}

// SolidifyCascadeMetadataOnMoveOutInTx 当条目移出原级联源目录子树时，自动将其继承的级联绑定固化为独立自有绑定。
func SolidifyCascadeMetadataOnMoveOutInTx(
	ctx context.Context,
	tx pgx.Tx,
	newParentFolderID string,
	entryType string,
	entryID string,
) error {
	const sqlText = `
UPDATE metadata_links ml
SET is_cascade = FALSE, source_folder_id = NULL
WHERE ml.entry_type = $1 AND ml.entry_id = $2::uuid AND ml.source_folder_id IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM folder_tree ft
      WHERE ft.parent_id = ml.source_folder_id AND ft.folder_id = $3::uuid
  )`
	if _, err := tx.Exec(ctx, sqlText, entryType, entryID, newParentFolderID); err != nil {
		return apperr.Internal("vfs.SolidifyCascadeMetadataOnMoveOutInTx exec", err)
	}
	return nil
}

// SetMetadataValues 严格按五类字段定义校验并更新指定目录/文件的自定义元数据值。
func (svc *Service) SetMetadataValues(
	ctx context.Context,
	actor AccessContext,
	entryType string,
	entryID string,
	inputs []MetadataValueInput,
) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := svc.verifyCanEditEntryMetadataInTx(ctx, tx, actor, entryType, entryID); err != nil {
			return err
		}
		for _, valInput := range inputs {
			if err := validateAndPersistFieldValueInTx(ctx, tx, entryType, entryID, valInput, actor.UserID); err != nil {
				return err
			}
		}
		return nil
	})
}

func validateAndPersistFieldValueInTx(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	input MetadataValueInput,
	actorUserID string,
) error {
	fieldDef, err := loadSingleFieldWithBoundCheck(ctx, tx, entryType, entryID, input.FieldID)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM metadata_values WHERE entry_type = $1 AND entry_id = $2::uuid AND field_id = $3::uuid", entryType, entryID, fieldDef.ID); err != nil {
		return apperr.Internal("vfs.validateAndPersistFieldValueInTx clear old", err)
	}
	rawTrimmed := strings.TrimSpace(input.RawValue)
	switch fieldDef.FieldType {
	case "string":
		if rawTrimmed == "" {
			return nil
		}
		return insertTypedMetaValue(ctx, tx, entryType, entryID, fieldDef.ID, "", &input.RawValue, nil, nil, actorUserID)
	case "number":
		if rawTrimmed == "" {
			return nil
		}
		numVal, parseErr := strconv.ParseFloat(rawTrimmed, 64)
		if parseErr != nil {
			return apperr.BadRequest("invalid numeric metadata value for field " + fieldDef.Name)
		}
		return insertTypedMetaValue(ctx, tx, entryType, entryID, fieldDef.ID, "", nil, &numVal, nil, actorUserID)
	case "date":
		if rawTrimmed == "" {
			return nil
		}
		dateVal, parseErr := parseFlexibleMetadataDate(rawTrimmed)
		if parseErr != nil {
			return apperr.BadRequest("invalid date metadata value for field " + fieldDef.Name)
		}
		return insertTypedMetaValue(ctx, tx, entryType, entryID, fieldDef.ID, "", nil, nil, &dateVal, actorUserID)
	default:
		return persistChoiceMetadataValuesInTx(ctx, tx, entryType, entryID, fieldDef, input.OptionIDs, actorUserID)
	}
}

func parseFlexibleMetadataDate(raw string) (time.Time, error) {
	if parsed, err := time.Parse("2006-01-02", raw); err == nil {
		return parsed.UTC(), nil
	}
	return time.Parse(time.RFC3339, raw)
}

func persistChoiceMetadataValuesInTx(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	fieldDef MetadataFieldDef,
	optionIDs []string,
	actorUserID string,
) error {
	if fieldDef.FieldType == "single_choice" && len(optionIDs) > 1 {
		return apperr.BadRequest("single_choice field accepts at most one optionId")
	}
	allowed := make(map[string]bool, len(fieldDef.Options))
	for _, opt := range fieldDef.Options {
		allowed[opt.ID] = true
	}
	for _, chosen := range optionIDs {
		if !allowed[chosen] {
			return apperr.BadRequest("unknown metadata optionId: " + chosen)
		}
		if err := insertTypedMetaValue(ctx, tx, entryType, entryID, fieldDef.ID, chosen, nil, nil, nil, actorUserID); err != nil {
			return err
		}
	}
	return nil
}

func insertTypedMetaValue(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	fieldID string,
	optionID string,
	valStr *string,
	valNum *float64,
	valDate *time.Time,
	actorUserID string,
) error {
	const sqlText = `
INSERT INTO metadata_values (entry_type, entry_id, field_id, option_id, value_string, value_number, value_date, updated_by)
VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::uuid)`
	if _, err := tx.Exec(ctx, sqlText, entryType, entryID, fieldID, optionID, valStr, valNum, valDate, actorUserID); err != nil {
		return apperr.Internal("vfs.insertTypedMetaValue insert", err)
	}
	return nil
}

// GetEntryMetadata 查询指定目录/文件上已绑定的全部自定义元数据模板及已填值。
func (svc *Service) GetEntryMetadata(ctx context.Context, actor AccessContext, entryType string, entryID string) ([]EntryMetadataBundle, error) {
	if err := svc.verifyCanReadEntryMetadata(ctx, actor, entryType, entryID); err != nil {
		return nil, err
	}
	const linkSQL = `
SELECT ml.template_id::text, mt.name, ml.is_cascade, COALESCE(ml.source_folder_id::text, '')
FROM metadata_links ml
JOIN metadata_templates mt ON mt.id = ml.template_id
WHERE ml.entry_type = $1 AND ml.entry_id = $2::uuid
ORDER BY mt.created_at ASC`
	rows, err := svc.pool.Query(ctx, linkSQL, entryType, entryID)
	if err != nil {
		return nil, apperr.Internal("vfs.GetEntryMetadata query links", err)
	}
	defer rows.Close()

	bundles := make([]EntryMetadataBundle, 0)
	for rows.Next() {
		var item EntryMetadataBundle
		if err := rows.Scan(&item.TemplateID, &item.TemplateName, &item.IsCascade, &item.SourceFolderID); err != nil {
			return nil, apperr.Internal("vfs.GetEntryMetadata scan link", err)
		}
		bundles = append(bundles, item)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("vfs.GetEntryMetadata rows", err)
	}
	return hydrateMetadataBundlesValues(ctx, svc.pool, entryType, entryID, bundles)
}

func hydrateMetadataBundlesValues(
	ctx context.Context,
	querier db.Querier,
	entryType string,
	entryID string,
	bundles []EntryMetadataBundle,
) ([]EntryMetadataBundle, error) {
	allValues, err := loadEntryMetadataValueMap(ctx, querier, entryType, entryID)
	if err != nil {
		return nil, err
	}
	for idx := range bundles {
		fields, err := loadTemplateFields(ctx, querier, bundles[idx].TemplateID)
		if err != nil {
			return nil, err
		}
		bundles[idx].Fields = fields
		tplValues := make(map[string]any)
		for _, fld := range fields {
			if val, hasVal := allValues[fld.ID]; hasVal {
				tplValues[fld.ID] = val
			}
		}
		bundles[idx].Values = tplValues
	}
	return bundles, nil
}

func loadEntryMetadataValueMap(ctx context.Context, querier db.Querier, entryType string, entryID string) (map[string]any, error) {
	const sqlText = `
SELECT mv.field_id::text, mf.field_type, mv.option_id, mv.value_string, mv.value_number::float8, mv.value_date
FROM metadata_values mv
JOIN metadata_fields mf ON mf.id = mv.field_id
WHERE mv.entry_type = $1 AND mv.entry_id = $2::uuid`
	rows, err := querier.Query(ctx, sqlText, entryType, entryID)
	if err != nil {
		return nil, apperr.Internal("vfs.loadEntryMetadataValueMap query", err)
	}
	defer rows.Close()

	result := make(map[string]any)
	for rows.Next() {
		var fieldID, fieldType, optID string
		var valStr *string
		var valNum *float64
		var valDate *time.Time
		if err := rows.Scan(&fieldID, &fieldType, &optID, &valStr, &valNum, &valDate); err != nil {
			return nil, apperr.Internal("vfs.loadEntryMetadataValueMap scan", err)
		}
		assignDecodedMetadataValue(result, fieldID, fieldType, optID, valStr, valNum, valDate)
	}
	return result, rows.Err()
}

func assignDecodedMetadataValue(
	target map[string]any,
	fieldID string,
	fieldType string,
	optID string,
	valStr *string,
	valNum *float64,
	valDate *time.Time,
) {
	switch fieldType {
	case "string":
		if valStr != nil {
			target[fieldID] = *valStr
		}
	case "number":
		if valNum != nil {
			target[fieldID] = *valNum
		}
	case "date":
		if valDate != nil {
			target[fieldID] = valDate.UTC().Format(time.RFC3339)
		}
	case "single_choice":
		target[fieldID] = optID
	case "multi_choice":
		prev, isSlice := target[fieldID].([]string)
		if !isSlice {
			prev = nil
		}
		target[fieldID] = append(prev, optID)
	}
}

func loadTemplateFields(ctx context.Context, querier db.Querier, templateID string) ([]MetadataFieldDef, error) {
	const sqlText = `
SELECT id::text, template_id::text, name, description, field_type, options_json, sort_order
FROM metadata_fields WHERE template_id = $1::uuid ORDER BY sort_order ASC`
	rows, err := querier.Query(ctx, sqlText, templateID)
	if err != nil {
		return nil, apperr.Internal("vfs.loadTemplateFields query", err)
	}
	defer rows.Close()

	fields := make([]MetadataFieldDef, 0)
	for rows.Next() {
		var fld MetadataFieldDef
		var optsRaw []byte
		if err := rows.Scan(&fld.ID, &fld.TemplateID, &fld.Name, &fld.Description, &fld.FieldType, &optsRaw, &fld.SortOrder); err != nil {
			return nil, apperr.Internal("vfs.loadTemplateFields scan", err)
		}
		if len(optsRaw) > 0 {
			if err := json.Unmarshal(optsRaw, &fld.Options); err != nil {
				return nil, apperr.Internal("vfs.loadTemplateFields unmarshal options", err)
			}
		}
		fields = append(fields, fld)
	}
	return fields, rows.Err()
}

func loadSingleFieldWithBoundCheck(
	ctx context.Context,
	querier db.Querier,
	entryType string,
	entryID string,
	fieldID string,
) (MetadataFieldDef, error) {
	var fld MetadataFieldDef
	var optsRaw []byte
	const sqlText = `
SELECT mf.id::text, mf.template_id::text, mf.name, mf.field_type, mf.options_json
FROM metadata_fields mf
JOIN metadata_links ml ON ml.template_id = mf.template_id
WHERE mf.id = $1::uuid AND ml.entry_type = $2 AND ml.entry_id = $3::uuid`
	if err := querier.QueryRow(ctx, sqlText, fieldID, entryType, entryID).Scan(
		&fld.ID, &fld.TemplateID, &fld.Name, &fld.FieldType, &optsRaw,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return MetadataFieldDef{}, apperr.BadRequest("metadata field is not bound to target entry")
		}
		return MetadataFieldDef{}, apperr.Internal("vfs.loadSingleFieldWithBoundCheck scan", err)
	}
	if len(optsRaw) > 0 {
		if err := json.Unmarshal(optsRaw, &fld.Options); err != nil {
			return MetadataFieldDef{}, apperr.Internal("vfs.loadSingleFieldWithBoundCheck options", err)
		}
	}
	return fld, nil
}

// UnbindMetadataTemplate 解除目录或单文件上绑定的自定义元数据模板（对文件强制校验他人锁与系统永久封存锁）。
func (svc *Service) UnbindMetadataTemplate(
	ctx context.Context,
	actor AccessContext,
	entryType string,
	entryID string,
	templateID string,
) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := svc.verifyCanEditEntryMetadataInTx(ctx, tx, actor, entryType, entryID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			"DELETE FROM metadata_links WHERE template_id = $1::uuid AND entry_type = $2 AND entry_id = $3::uuid",
			templateID, entryType, entryID,
		); err != nil {
			return apperr.Internal("vfs.UnbindMetadataTemplate delete", err)
		}
		return nil
	})
}

func (svc *Service) verifyCanEditEntryMetadataInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	entryType string,
	entryID string,
) error {
	if entryType == "folder" {
		if actor.PortalType == access.PORTAL_GUEST {
			return apperr.Forbidden("guest accounts cannot modify folder metadata")
		}
		folder, err := loadFolderByID(ctx, tx, entryID, actor.UserID)
		if err != nil {
			return err
		}
		if folder.RootFolderType == "trash_root" {
			return apperr.NotFound("folder not found")
		}
		rootRoomID := resolveTargetRootRoomID(folder)
		if err := acquireRoomLifecycleLockInTx(ctx, tx, rootRoomID, false); err != nil {
			return err
		}
		if err := verifyFolderMetadataNotArchivedInTx(ctx, tx, folder, rootRoomID); err != nil {
			return err
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
		if err != nil || (!caps.CanEditExisting && !caps.CanCreateContent) {
			return apperr.Forbidden("insufficient permissions to modify folder metadata")
		}
		return nil
	}
	if entryType == "file" {
		_, err := svc.loadAndVerifyEditableVersionTargetInTx(ctx, tx, actor, entryID, "insufficient permissions to modify file metadata")
		return err
	}
	return apperr.BadRequest("entryType must be 'folder' or 'file'")
}

func verifyFolderMetadataNotArchivedInTx(ctx context.Context, tx pgx.Tx, folder FolderEntry, rootRoomID string) error {
	if folder.RootFolderType == "archive_root" {
		return apperr.Forbidden("cannot modify metadata inside an archived room")
	}
	if rootRoomID == "" {
		return nil
	}
	var roomRootType string
	if err := tx.QueryRow(ctx, "SELECT root_folder_type FROM folders WHERE id = $1::uuid", rootRoomID).Scan(&roomRootType); err == nil && roomRootType == "archive_root" {
		return apperr.Forbidden("cannot modify metadata inside an archived room")
	}
	return nil
}

func copyClonedFolderMetadataAndOrderInTx(
	ctx context.Context,
	tx pgx.Tx,
	srcFolderID string,
	destFolderID string,
	destParentFolderID string,
	actorUserID string,
) error {
	if strings.TrimSpace(destParentFolderID) != "" {
		if err := inheritCascadeMetadataToEntryInTx(ctx, tx, destParentFolderID, "folder", destFolderID, actorUserID); err != nil {
			return err
		}
	}
	if err := copyFolderOwnMetadataLinksInTx(ctx, tx, srcFolderID, destFolderID, actorUserID); err != nil {
		return err
	}
	if err := copyClonedEntryMetadataValuesInTx(ctx, tx, "folder", srcFolderID, destFolderID, actorUserID); err != nil {
		return err
	}
	return copyClonedEntryFilesOrderInTx(ctx, tx, "folder", srcFolderID, destFolderID, destParentFolderID)
}

func copyFolderOwnMetadataLinksInTx(ctx context.Context, tx pgx.Tx, srcFolderID string, destFolderID string, actorUserID string) error {
	const queryLinksSQL = `
SELECT template_id::text, is_cascade, COALESCE(source_folder_id::text, ''), cascade_conflict
FROM metadata_links
WHERE entry_type = 'folder' AND entry_id = $1::uuid`
	rows, err := tx.Query(ctx, queryLinksSQL, srcFolderID)
	if err != nil {
		return apperr.Internal("vfs.copyFolderOwnMetadataLinksInTx query", err)
	}
	defer rows.Close()

	type folderMetaLinkSpec struct {
		tplID    string
		cascade  bool
		srcID    string
		conflict string
	}
	var specs []folderMetaLinkSpec
	for rows.Next() {
		var sp folderMetaLinkSpec
		if scanErr := rows.Scan(&sp.tplID, &sp.cascade, &sp.srcID, &sp.conflict); scanErr != nil {
			return apperr.Internal("vfs.copyFolderOwnMetadataLinksInTx scan", scanErr)
		}
		specs = append(specs, sp)
	}
	if err := rows.Err(); err != nil {
		return apperr.Internal("vfs.copyFolderOwnMetadataLinksInTx rows", err)
	}
	for _, sp := range specs {
		isSelfCascadeRoot := sp.cascade && (sp.srcID == "" || sp.srcID == srcFolderID)
		mappedSrcID := ""
		if isSelfCascadeRoot {
			mappedSrcID = destFolderID
		}
		if err := upsertSingleMetadataLinkInTx(ctx, tx, sp.tplID, "folder", destFolderID, isSelfCascadeRoot, mappedSrcID, sp.conflict, actorUserID, isSelfCascadeRoot); err != nil {
			return err
		}
	}
	return nil
}

func copyClonedFileAttributesInTx(
	ctx context.Context,
	tx pgx.Tx,
	srcFileID string,
	destFileID string,
	destParentFolderID string,
	actorUserID string,
	includeFilesOrder bool,
) error {
	if err := inheritCascadeMetadataToEntryInTx(ctx, tx, destParentFolderID, "file", destFileID, actorUserID); err != nil {
		return err
	}
	const copyFileLinksSQL = `
INSERT INTO metadata_links (template_id, entry_type, entry_id, is_cascade, source_folder_id, cascade_conflict, created_by)
SELECT ml.template_id, 'file', $1::uuid, FALSE, NULL, ml.cascade_conflict, $2::uuid
FROM metadata_links ml
WHERE ml.entry_type = 'file' AND ml.entry_id = $3::uuid
ON CONFLICT (template_id, entry_type, entry_id) DO NOTHING`
	if _, err := tx.Exec(ctx, copyFileLinksSQL, destFileID, actorUserID, srcFileID); err != nil {
		return apperr.Internal("vfs.copyClonedFileAttributesInTx copy links", err)
	}
	if err := copyClonedEntryMetadataValuesInTx(ctx, tx, "file", srcFileID, destFileID, actorUserID); err != nil {
		return err
	}
	if err := copyClonedFormTemplatePropertiesInTx(ctx, tx, srcFileID, destFileID); err != nil {
		return err
	}
	if !includeFilesOrder {
		return nil
	}
	return copyClonedEntryFilesOrderInTx(ctx, tx, "file", srcFileID, destFileID, destParentFolderID)
}

func copyClonedEntryMetadataValuesInTx(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	srcEntryID string,
	destEntryID string,
	actorUserID string,
) error {
	if srcEntryID == destEntryID {
		return nil
	}
	const clearExistingSQL = `
DELETE FROM metadata_values
WHERE entry_type = $1 AND entry_id = $2::uuid
  AND field_id IN (SELECT field_id FROM metadata_values WHERE entry_type = $1 AND entry_id = $3::uuid)`
	if _, err := tx.Exec(ctx, clearExistingSQL, entryType, destEntryID, srcEntryID); err != nil {
		return apperr.Internal("vfs.copyClonedEntryMetadataValuesInTx clear", err)
	}
	const copyValuesSQL = `
INSERT INTO metadata_values (entry_type, entry_id, field_id, option_id, value_string, value_number, value_date, updated_by)
SELECT $1, $2::uuid, mv.field_id, mv.option_id, mv.value_string, mv.value_number, mv.value_date, $3::uuid
FROM metadata_values mv
JOIN metadata_fields mf ON mf.id = mv.field_id
JOIN metadata_links ml ON ml.template_id = mf.template_id AND ml.entry_type = $1 AND ml.entry_id = $2::uuid
WHERE mv.entry_type = $1 AND mv.entry_id = $4::uuid
ON CONFLICT DO NOTHING`
	if _, err := tx.Exec(ctx, copyValuesSQL, entryType, destEntryID, actorUserID, srcEntryID); err != nil {
		return apperr.Internal("vfs.copyClonedEntryMetadataValuesInTx insert", err)
	}
	return nil
}

func copyClonedEntryFilesOrderInTx(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	srcEntryID string,
	destEntryID string,
	destParentFolderID string,
) error {
	if strings.TrimSpace(destParentFolderID) == "" || srcEntryID == destEntryID {
		return nil
	}
	var sortOrder int
	err := tx.QueryRow(ctx,
		"SELECT sort_order FROM files_order WHERE entry_type = $1 AND entry_id = $2::uuid",
		entryType, srcEntryID,
	).Scan(&sortOrder)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return apperr.Internal("vfs.copyClonedEntryFilesOrderInTx query", err)
	}
	const upsertOrderSQL = `
INSERT INTO files_order (entry_type, entry_id, parent_folder_id, sort_order)
VALUES ($1, $2::uuid, $3::uuid, $4)
ON CONFLICT (entry_type, entry_id) DO UPDATE SET parent_folder_id = EXCLUDED.parent_folder_id, sort_order = EXCLUDED.sort_order`
	if _, err := tx.Exec(ctx, upsertOrderSQL, entryType, destEntryID, destParentFolderID, sortOrder); err != nil {
		return apperr.Internal("vfs.copyClonedEntryFilesOrderInTx upsert", err)
	}
	return nil
}

func (svc *Service) verifyCanReadEntryMetadata(ctx context.Context, actor AccessContext, entryType string, entryID string) error {
	if entryType == "folder" {
		folder, err := loadFolderByID(ctx, svc.pool, entryID, actor.UserID)
		if err != nil {
			return err
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
		if err != nil || !caps.CanRead {
			return apperr.Forbidden("insufficient permissions to read folder metadata")
		}
		return nil
	}
	if entryType == "file" {
		file, err := loadFileByID(ctx, svc.pool, entryID, actor.UserID)
		if err != nil {
			return err
		}
		_, caps, err := svc.ResolveFileAccess(ctx, svc.pool, file, actor)
		if err != nil || !caps.CanRead {
			return apperr.Forbidden("insufficient permissions to read file metadata")
		}
		return nil
	}
	return apperr.BadRequest("entryType must be 'folder' or 'file'")
}
