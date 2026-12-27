import { createFrontendModule } from '@backstage/frontend-plugin-api';
import {
  createFormField,
  FormFieldBlueprint,
} from '@backstage/plugin-scaffolder-react/alpha';
import { makeFieldSchema } from '@backstage/plugin-scaffolder-react';
import { EnvField } from './EnvField';
import { validateEnv } from './envState';
import { GitopsField } from './GitopsField';
import { ImageField } from './ImageField';
import { SourceField, sourceProblem } from './SourceField';

const gitopsField = FormFieldBlueprint.make({
  name: 'byo-gitops',
  params: {
    field: async () =>
      createFormField({
        name: 'ByoGitopsAccess',
        component: GitopsField,
        schema: makeFieldSchema({ output: z => z.string() }),
      }),
  },
});

const imageField = FormFieldBlueprint.make({
  name: 'byo-image',
  params: {
    field: async () =>
      createFormField({
        name: 'ByoImage',
        component: ImageField,
        schema: makeFieldSchema({
          output: z =>
            z.object({
              repository: z.string(),
              tag: z.string(),
              registry: z.string().optional(),
            }),
        }),
        validation: (data, field) => {
          if (!data?.repository || !data.tag) {
            field.addError('Give the image and its version');
          }
        },
      }),
  },
});

const sourceField = FormFieldBlueprint.make({
  name: 'byo-source',
  params: {
    field: async () =>
      createFormField({
        name: 'ByoSource',
        component: SourceField,
        schema: makeFieldSchema({ output: z => z.string() }),
        validation: (data, field) => {
          const problem = sourceProblem(data);
          if (problem) field.addError(problem);
        },
      }),
  },
});

const envField = FormFieldBlueprint.make({
  name: 'byo-env',
  params: {
    field: async () =>
      createFormField({
        name: 'ByoEnv',
        component: EnvField,
        schema: makeFieldSchema({
          output: z =>
            z.object({
              plain: z.record(z.string()),
              secretKeys: z.array(z.string()),
              storedFor: z.string().optional(),
              unread: z.boolean().optional(),
            }),
          uiOptions: z =>
            z.object({
              env: z.enum(['dev', 'prod']).optional(),
              update: z.boolean().optional(),
            }),
        }),
        validation: (data, field) => {
          const problem = validateEnv(data);
          if (problem) field.addError(problem);
        },
      }),
  },
});

/** Form fields of the "Bring your own app" template (ADR 0029). */
export const byoModule = createFrontendModule({
  pluginId: 'scaffolder',
  extensions: [gitopsField, imageField, sourceField, envField],
});
