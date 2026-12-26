import { DEFAULT_NAMESPACE } from '@backstage/catalog-model';
import {
  CatalogProcessorParser,
  parseEntityYaml,
  processingResult,
} from '@backstage/plugin-catalog-node';
import { TEAM_ANNOTATION } from './entity';

/**
 * Reads catalog files, and refuses entries that look like a team's own app: those come only from the
 * provider in this module. The first location to use a name keeps it, so without this anyone could
 * register `acme/users` before team acme does, with their own links. It must happen here: a processor
 * runs when the name is already taken.
 */
export const parseEntities: CatalogProcessorParser = async function* parse({
  data,
  location,
}) {
  for (const result of parseEntityYaml(data, location)) {
    if (result.type === 'entity') {
      const { namespace, annotations } = result.entity.metadata ?? {};
      if (
        (namespace &&
          String(namespace).toLocaleLowerCase('en-US') !== DEFAULT_NAMESPACE) ||
        annotations?.[TEAM_ANNOTATION] !== undefined
      ) {
        yield processingResult.inputError(
          location,
          `The namespace ${
            namespace ?? DEFAULT_NAMESPACE
          } and the annotation ${TEAM_ANNOTATION} are for apps that teams bring. Leave them out.`,
        );
        continue;
      }
    }
    yield result;
  }
};
