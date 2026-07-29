import {
  Checkbox,
  JsonInput,
  MultiSelect,
  NumberInput,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useState } from "react";
import { ClearButton } from "../../elements/ClearButton/ClearButton";
import type { InspectorFormSchema } from "../../../utils/jsonUtils";

const FieldLabel = Text.withProps({
  fw: 500,
  size: "sm",
});

const FieldDescription = Text.withProps({
  size: "xs",
  c: "dimmed",
});

// Indented column for a nested object's sub-fields.
const IndentedStack = Stack.withProps({ gap: "sm", pl: "md" });

const SchemaJsonInput = JsonInput.withProps({
  formatOnBlur: true,
  autosize: true,
});

function serializeJson(value: unknown): string {
  return value === undefined ? "" : (JSON.stringify(value, null, 2) ?? "");
}

interface ComplexJsonFieldProps {
  label: string;
  description?: string;
  required: boolean;
  disabled: boolean;
  value: unknown;
  onChange: (value: unknown) => void;
}

interface JsonEditorState {
  draft: string;
  externalText: string;
  publishedText: string | null;
  invalid: boolean;
}

/**
 * Keeps the editor's raw text separate from parsed form state. JSON is usually
 * invalid between keystrokes; publishing that partial text to the parent would
 * make the controlled field stringify it as a JSON string on the next render.
 */
function ComplexJsonField({
  label,
  description,
  required,
  disabled,
  value,
  onChange,
}: ComplexJsonFieldProps) {
  const externalText = serializeJson(value);
  const [editor, setEditor] = useState<JsonEditorState>({
    draft: externalText,
    externalText,
    publishedText: null,
    invalid: false,
  });

  if (externalText !== editor.externalText) {
    if (editor.publishedText === externalText) {
      setEditor({
        ...editor,
        externalText,
        publishedText: null,
      });
    } else {
      setEditor({
        draft: externalText,
        externalText,
        publishedText: null,
        invalid: false,
      });
    }
  }

  const handleChange = (nextDraft: string): void => {
    try {
      const parsed = JSON.parse(nextDraft);
      setEditor({
        ...editor,
        draft: nextDraft,
        publishedText: serializeJson(parsed),
        invalid: false,
      });
      onChange(parsed);
    } catch {
      // Clear a previously-valid value once, but keep the partial editor text
      // local so subsequent keystrokes are not escaped or reformatted.
      const shouldClear = !editor.invalid && value !== undefined;
      setEditor({
        ...editor,
        draft: nextDraft,
        publishedText: shouldClear ? "" : editor.publishedText,
        invalid: true,
      });
      if (shouldClear) {
        onChange(undefined);
      }
    }
  };

  return (
    <SchemaJsonInput
      label={label}
      description={description}
      withAsterisk={required}
      disabled={disabled}
      value={editor.draft}
      onChange={handleChange}
    />
  );
}

/**
 * Pair enum values with their non-standard `enumNames` titles into Mantine
 * `{ value, label }[]` option data. Falls back to bare enum values when
 * `enumNames` is absent or its length does not match `enum`, since a wrong-length
 * zip would mislabel options — worse than showing the raw values.
 */
function toEnumData(
  values: string[],
  names: string[] | undefined,
): string[] | { value: string; label: string }[] {
  if (names && names.length === values.length) {
    return values.map((value, index) => ({ value, label: names[index] }));
  }
  return values;
}

export interface SchemaFormProps {
  schema: InspectorFormSchema;
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  disabled?: boolean;
}

function getDefaultValue(fieldSchema: InspectorFormSchema): unknown {
  if (fieldSchema.default !== undefined) {
    return fieldSchema.default;
  }
  return undefined;
}

function resolveValue(
  value: unknown,
  fieldSchema: InspectorFormSchema,
): unknown {
  if (value !== undefined) {
    return value;
  }
  return getDefaultValue(fieldSchema);
}

export function SchemaForm({
  schema,
  values,
  onChange,
  disabled = false,
}: SchemaFormProps) {
  const properties = schema.properties ?? {};
  const requiredFields = schema.required ?? [];

  function handleFieldChange(fieldName: string, fieldValue: unknown) {
    onChange({ ...values, [fieldName]: fieldValue });
  }

  function renderField(fieldName: string, fieldSchema: InspectorFormSchema) {
    const isRequired = requiredFields.includes(fieldName);
    const label = fieldSchema.title ?? fieldName;
    const description = fieldSchema.description;
    const hasExplicitValue = Object.hasOwn(values, fieldName);
    const rawValue = resolveValue(values[fieldName], fieldSchema);

    // string with enum
    if (fieldSchema.type === "string" && fieldSchema.enum) {
      return (
        <Select
          key={fieldName}
          label={label}
          description={description}
          withAsterisk={isRequired}
          disabled={disabled}
          data={toEnumData(fieldSchema.enum, fieldSchema.enumNames)}
          value={(rawValue as string) ?? null}
          onChange={(val) => handleFieldChange(fieldName, val)}
        />
      );
    }

    // string with oneOf
    if (fieldSchema.type === "string" && fieldSchema.oneOf) {
      const data = fieldSchema.oneOf.map((item) => ({
        value: String(item.const ?? ""),
        label: item.title ?? String(item.const ?? ""),
      }));
      return (
        <Select
          key={fieldName}
          label={label}
          description={description}
          withAsterisk={isRequired}
          disabled={disabled}
          data={data}
          value={(rawValue as string) ?? null}
          onChange={(val) => handleFieldChange(fieldName, val)}
        />
      );
    }

    // plain string
    if (fieldSchema.type === "string") {
      return (
        <TextInput
          key={fieldName}
          label={label}
          description={description}
          withAsterisk={isRequired}
          disabled={disabled}
          value={(rawValue as string) ?? ""}
          minLength={fieldSchema.minLength}
          maxLength={fieldSchema.maxLength}
          onChange={(event) =>
            handleFieldChange(fieldName, event.currentTarget.value)
          }
          rightSectionPointerEvents="auto"
          rightSection={
            rawValue ? (
              <ClearButton onClick={() => handleFieldChange(fieldName, "")} />
            ) : null
          }
        />
      );
    }

    // number or integer
    if (fieldSchema.type === "number" || fieldSchema.type === "integer") {
      return (
        <NumberInput
          key={fieldName}
          label={label}
          description={description}
          withAsterisk={isRequired}
          disabled={disabled}
          value={(rawValue as number) ?? ""}
          min={fieldSchema.minimum}
          max={fieldSchema.maximum}
          onChange={(val) => {
            const numericValue = typeof val === "string" ? undefined : val;
            handleFieldChange(fieldName, numericValue);
          }}
        />
      );
    }

    // boolean
    if (fieldSchema.type === "boolean") {
      return (
        <Checkbox
          key={fieldName}
          label={label}
          description={description}
          disabled={disabled}
          checked={(rawValue as boolean) ?? false}
          onChange={(event) =>
            handleFieldChange(fieldName, event.currentTarget.checked)
          }
        />
      );
    }

    // array of enum values (multi-select)
    if (fieldSchema.type === "array" && fieldSchema.items?.enum) {
      const data = toEnumData(
        fieldSchema.items.enum,
        fieldSchema.items.enumNames,
      );
      return (
        <MultiSelect
          key={fieldName}
          label={label}
          description={description}
          withAsterisk={isRequired}
          disabled={disabled}
          data={data}
          value={(rawValue as string[]) ?? []}
          onChange={(val) => handleFieldChange(fieldName, val)}
        />
      );
    }

    // array with items having anyOf
    if (fieldSchema.type === "array" && fieldSchema.items?.anyOf) {
      const data = fieldSchema.items.anyOf.map((item) => ({
        value: String(item.const ?? ""),
        label: item.title ?? String(item.const ?? ""),
      }));
      return (
        <MultiSelect
          key={fieldName}
          label={label}
          description={description}
          withAsterisk={isRequired}
          disabled={disabled}
          data={data}
          value={(rawValue as string[]) ?? []}
          onChange={(val) => handleFieldChange(fieldName, val)}
        />
      );
    }

    // nested object
    if (fieldSchema.type === "object" && fieldSchema.properties) {
      return (
        <Stack key={fieldName} gap="sm">
          <FieldLabel>{label}</FieldLabel>
          {description && <FieldDescription>{description}</FieldDescription>}
          <IndentedStack>
            <SchemaForm
              schema={fieldSchema}
              values={(rawValue as Record<string, unknown>) ?? {}}
              onChange={(nestedValues) =>
                handleFieldChange(fieldName, nestedValues)
              }
              disabled={disabled}
            />
          </IndentedStack>
        </Stack>
      );
    }

    // fallback: JsonInput for complex schemas
    return (
      <ComplexJsonField
        key={fieldName}
        label={label}
        description={description}
        required={isRequired}
        disabled={disabled}
        value={hasExplicitValue ? values[fieldName] : fieldSchema.default}
        onChange={(value) => handleFieldChange(fieldName, value)}
      />
    );
  }

  return (
    <Stack gap="sm">
      {Object.entries(properties).map(([fieldName, fieldSchema]) =>
        renderField(fieldName, fieldSchema),
      )}
    </Stack>
  );
}
