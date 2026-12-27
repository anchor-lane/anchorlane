// @ts-check

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('builds', table => {
    table.string('id').primary().comment('Name of the Workflow');
    table.string('team').notNullable();
    table.string('app').notNullable();
    table
      .string('commit')
      .notNullable()
      .comment(
        'Newest commit when the build started, then the one that was built',
      );
    table.string('branch').notNullable();
    table.string('config').notNullable().comment('Hash of build.yaml');
    table.string('trigger').notNullable().comment('push or manual');
    table.string('requested_by').nullable();
    table
      .string('status')
      .notNullable()
      .comment('queued, running, succeeded or failed');
    table.string('step').nullable().comment('Step that runs, or that failed');
    table.text('message').nullable();
    table.string('tag').nullable();
    table.string('digest').nullable();
    table
      .string('deploy')
      .nullable()
      .comment('null, committed, proposed or skipped');
    table.text('deploy_note').nullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('finished_at', { useTz: true }).nullable();
    table.index(['team', 'app', 'created_at']);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTable('builds');
};
