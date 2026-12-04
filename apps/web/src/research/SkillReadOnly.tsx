import styles from "./SkillEditor.module.css";
export function SkillReadOnly({
  instructions,
  template,
}: {
  instructions: string;
  template: string;
}) {
  return (
    <div className={styles.readOnly}>
      <section>
        <h3>技能指令</h3>
        <div>{instructions}</div>
      </section>
      <section>
        <h3>输出模板</h3>
        <div>{template}</div>
      </section>
    </div>
  );
}
