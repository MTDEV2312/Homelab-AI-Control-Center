// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import AuthGate from "../../src/components/AuthGate.vue";

describe("AuthGate component", () => {
  it("renders setup mode with new-password autocomplete and emits submit payload", async () => {
    const wrapper = mount(AuthGate, {
      props: { mode: "setup" },
    });

    expect(wrapper.find("#auth-heading").text()).toContain("Initialize Control Center");
    const username = wrapper.find("#auth-username");
    const password = wrapper.find("#auth-password");
    expect(username.attributes("autocomplete")).toBe("username");
    expect(password.attributes("autocomplete")).toBe("new-password");
    expect(password.attributes("type")).toBe("password");

    const toggleBtn = wrapper.find(".toggle-password-btn");
    expect(toggleBtn.attributes("aria-pressed")).toBe("false");
    await toggleBtn.trigger("click");
    expect(toggleBtn.attributes("aria-pressed")).toBe("true");
    expect(password.attributes("type")).toBe("text");

    await username.setValue("  admin  ");
    await password.setValue("super-secret-123");
    await wrapper.find("form").trigger("submit.prevent");

    expect(wrapper.emitted("submit")?.[0]).toEqual([
      { username: "admin", password: "super-secret-123" },
    ]);
  });

  it("renders login mode with current-password autocomplete and accessible error alert", () => {
    const wrapper = mount(AuthGate, {
      props: {
        mode: "login",
        error: "Invalid username or password",
      },
    });

    expect(wrapper.find("#auth-heading").text()).toContain("Sign In to Control Center");
    expect(wrapper.find("#auth-password").attributes("autocomplete")).toBe("current-password");
    expect(wrapper.find("#auth-password").attributes("aria-invalid")).toBe("true");
    const alert = wrapper.find('[role="alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toBe("Invalid username or password");
  });
});
