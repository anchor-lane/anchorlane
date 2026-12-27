import { InputError } from '@backstage/errors';
import {
  Document,
  isMap,
  isScalar,
  Pair,
  parseDocument,
  Scalar,
  YAMLMap,
} from 'yaml';

/** Names that YAML 1.1 reads as true or false. */
const YAML_1_1_WORD = /^(y|n|yes|no|on|off|true|false)$/i;

/** A few seconds of parsing at most: every other request waits for it. */
export const MAX_VALUES = 64 * 1024;

export function readValues(text: string, file: string): Document {
  // The library's own check compares every key with every other one, which takes minutes for a file
  // of many keys. The sections that are edited here are checked below.
  const values = parseDocument(text, { uniqueKeys: false });
  if (values.errors.length > 0 || !isMap(values.contents)) {
    throw new InputError(`${file} is not a valid YAML file. Correct it first.`);
  }
  try {
    values.toJS();
  } catch {
    throw new InputError(`${file} uses too many YAML aliases. Write them out.`);
  }
  for (const section of [undefined, 'image', 'probes', 'metrics', 'env']) {
    const map = section ? values.get(section) : values.contents;
    if (!isMap(map)) continue;
    const keys = map.items.map(({ key }) => String(key));
    if (new Set(keys).size < keys.length) {
      throw new InputError(
        `${file} has the same key twice${
          section ? ` under ${section}` : ''
        }. Correct it first.`,
      );
    }
  }
  return values;
}

/**
 * Sets a value. Text is always in quotes: Helm reads YAML 1.1, where a bare `no` is false and
 * `1_000` is a number.
 */
export function putValue(values: Document, path: string[], value: unknown) {
  const node = values.getIn(path, true);
  const map = values.getIn(path.slice(0, -1));
  if (isScalar(node)) {
    // A bare `no:` in a file that was written by hand would still be false for Helm.
    const name = isMap(map) && map.items.find(item => item.value === node)?.key;
    if (isScalar(name) && YAML_1_1_WORD.test(String(name.value))) {
      name.type = 'QUOTE_DOUBLE';
    }
    node.value = value; // keeps its comment
    if (typeof value === 'string') node.type = 'QUOTE_DOUBLE';
    return;
  }
  const scalar = values.createNode(value);
  if (isScalar(scalar) && typeof value === 'string') {
    scalar.type = 'QUOTE_DOUBLE';
  }
  const key = path[path.length - 1];
  const parent = path.slice(0, -1);
  if (!YAML_1_1_WORD.test(key)) values.setIn(path, scalar);
  else {
    values.deleteIn(path);
    const name = new Scalar(key);
    name.type = 'QUOTE_DOUBLE';
    if (!isMap(values.getIn(parent))) {
      values.setIn(parent, values.createNode({}));
    }
    (values.getIn(parent) as YAMLMap).add(new Pair(name, scalar));
  }
}
